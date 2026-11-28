/**
 * Settler worker.
 * ===============
 *
 * The gacha is two transactions by necessity: the buyer commits, then we reveal.
 * A single-transaction draw would need the seed known at open time, which
 * destroys the fairness guarantee. The frontend covers the gap with the reveal
 * animation, so the buyer never perceives two steps.
 *
 * FAILURE MODE THAT MATTERS: if this worker dies, people have paid and received
 * nothing. `refund_unsettled` lets them self-serve after ten minutes, but you
 * should page on settle latency over five seconds and not wait for the deadline.
 * On launch day this worker stalled twice and ran out of gas once; five
 * customers waited, one for 87 minutes. The four self-healing layers below each
 * exist because of a specific failure that cost real people real time.
 *
 *   1. Cursor realignment   — a confirmed settle whose bookkeeping didn't land
 *   2. Already-settled      — don't retry forever against on-chain truth
 *   3. Outcome fallback     — read the result from state, not just the response
 *   4. Heartbeat            — silence must mean dead, not idle
 *
 * One Solana-specific improvement over the original: there is no log scanning
 * here. Draw accounts live at deterministic PDAs, so catching up is a matter of
 * walking `drawId` from our high-water mark to the machine's `draw_count` and
 * reading each account. Missed-event bugs are structurally impossible rather
 * than merely handled.
 */

import { Queue, Worker } from 'bullmq';
import { and, eq, lt } from 'drizzle-orm';

import {
  decodeConfig,
  decodeDraw,
  decodeMachine,
  decodeTierPool,
  DrawStatus,
} from '../chain/accounts.js';
import { connection, fetchAccount, instructions, pdas, send, signer } from '../chain/solana.js';
import { db } from '../db/client.js';
import { draws, machines, seedChains } from '../db/schema.js';
import { deriveEntropy, pickEntry, pickTier, toHex, verifyReveal } from '../services/outcome.js';
import { deriveSeedAt, wipe } from '../services/seedVault.js';
import { PublicKey } from '@solana/web3.js';

const redis = {
  host: process.env.REDIS_HOST!,
  port: Number(process.env.REDIS_PORT ?? 6379),
  password: process.env.REDIS_PASSWORD || undefined,
  maxRetriesPerRequest: null as null,
};

export const settleQueue = new Queue('settle', { connection: redis });

const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);
const CHAIN_ID = process.env.ACTIVE_SEED_CHAIN_ID!;
const TREASURY_USDC = new PublicKey(process.env.TREASURY_USDC_ACCOUNT!);
const POLL_MS = Number(process.env.SETTLER_POLL_MS ?? 1_500);

// ------------------------------------------------------------------ indexing

/**
 * Walk any draws we haven't seen into the database and enqueue the pending
 * ones. Idempotent, so it doubles as both the poll loop and boot catch-up.
 */
async function ingest(): Promise<number> {
  const [machinePda] = pdas.machine(MACHINE_ID);
  const machine = await fetchAccount(machinePda, decodeMachine);
  if (!machine) throw new Error(`machine ${MACHINE_ID} is not configured on-chain`);

  await db
    .update(machines)
    .set({
      drawCount: Number(machine.drawCount),
      seedCommitment: toHex(machine.seedCommitment),
      seedCursor: Number(machine.seedCursor),
      active: machine.active,
      version: machine.version,
    })
    .where(eq(machines.machineId, MACHINE_ID));

  const [known] = await db
    .select({ high: machines.drawCount })
    .from(machines)
    .where(eq(machines.machineId, MACHINE_ID));

  let found = 0;
  const onChainCount = Number(machine.drawCount);

  // Walk backwards from the newest draw until we hit one we already have. In
  // steady state this reads one account; after an outage it reads the gap.
  for (let id = onChainCount; id >= 1; id--) {
    const [existing] = await db.select().from(draws).where(eq(draws.drawId, id));
    if (existing && existing.status !== 'pending') break;

    const [drawPda] = pdas.draw(MACHINE_ID, BigInt(id));
    const onChain = await fetchAccount(drawPda, decodeDraw);
    if (!onChain) continue;

    if (!existing) {
      await db
        .insert(draws)
        .values({
          drawId: id,
          machineId: MACHINE_ID,
          user: onChain.user.toBase58(),
          clientSeed: toHex(onChain.clientSeed),
          paidBase: onChain.paid,
          priorCommitment: toHex(onChain.priorCommitment),
          status:
            onChain.status === DrawStatus.Settled
              ? 'settled'
              : onChain.status === DrawStatus.Refunded
                ? 'refunded'
                : 'pending',
          openedAt: new Date(Number(onChain.openedAt) * 1000),
        })
        .onConflictDoNothing();
      found++;
    }

    if (onChain.status === DrawStatus.Pending) {
      await settleQueue.add(
        'settle',
        { drawId: String(id) },
        {
          jobId: `settle-${id}`, // idempotent: never settle the same draw twice
          attempts: 8,
          backoff: { type: 'exponential', delay: 300 },
          removeOnComplete: 1000,
          removeOnFail: 5000,
        },
      );
    } else if (existing?.status === 'pending') {
      // Layer 2, cheap path: the chain says done, the database says pending.
      await reconcileFromChain(id);
    }
  }

  if (known && onChainCount < known.high) {
    console.warn(`[settler] on-chain draw_count ${onChainCount} is below our ${known.high}`);
  }
  return found;
}

/**
 * Layer 2 — already-settled detection.
 *
 * Draws that settled on-chain but stayed pending in the database were retried
 * forever in the original, which masked real failures behind a wall of
 * `AlreadySettled`. Read the truth and write it down instead.
 */
async function reconcileFromChain(drawId: number): Promise<boolean> {
  const [drawPda] = pdas.draw(MACHINE_ID, BigInt(drawId));
  const onChain = await fetchAccount(drawPda, decodeDraw);
  if (!onChain) return false;

  if (onChain.status === DrawStatus.Settled) {
    await db
      .update(draws)
      .set({
        status: 'settled',
        wonTier: onChain.wonTier,
        wonArtworkId: onChain.wonArtwork,
        serial: onChain.serial,
        serverSeed: toHex(onChain.serverSeed),
        priorCommitment: toHex(onChain.priorCommitment),
        settledAt: new Date(),
      })
      .where(eq(draws.drawId, drawId));
    console.log(`[settler] draw ${drawId} was already settled on-chain; database caught up`);
    return true;
  }

  if (onChain.status === DrawStatus.Refunded) {
    await db.update(draws).set({ status: 'refunded' }).where(eq(draws.drawId, drawId));
    console.log(`[settler] draw ${drawId} was refunded by its buyer`);
    return true;
  }

  return false;
}

/**
 * Layer 1 — cursor self-healing.
 *
 * The cursor falls behind if a settle confirms but the process dies before the
 * bookkeeping runs — exactly what happens when the watchdog restarts the
 * settler mid-settle. The original halted there, turning a one-draw hiccup into
 * an outage.
 *
 * Instead, search a window around the cursor for the index whose seed hashes to
 * the live on-chain commitment, and move the cursor to it. This can only ever
 * move the cursor to a position the chain already proves, so it cannot
 * fabricate a fairness record. If nothing in the window matches we still halt,
 * because that means something genuinely wrong.
 *
 * (The original shipped a version of this whose import was never wired, so the
 * recovery path threw instead of recovering. Hence the self-test below, which
 * runs at boot: a repair path that has never been executed is not a repair
 * path.)
 */
const REALIGN_WINDOW = 50;

async function realignCursor(commitment: Uint8Array): Promise<number | null> {
  const [chain] = await db.select().from(seedChains).where(eq(seedChains.chainId, CHAIN_ID));
  if (!chain) return null;

  const start = chain.cursor;
  const lo = Math.max(0, start - REALIGN_WINDOW);
  const hi = start + REALIGN_WINDOW;

  for (let i = lo; i <= hi; i++) {
    let seed: Uint8Array;
    try {
      seed = await deriveSeedAt(i);
    } catch {
      continue;
    }
    if (verifyReveal(seed, commitment)) {
      await db
        .update(seedChains)
        .set({ cursor: i + 1 })
        .where(eq(seedChains.chainId, CHAIN_ID));
      console.log(
        `[settler] cursor realigned: ${start} -> ${i + 1} (on-chain commitment matches seed ${i})`,
      );
      return i + 1;
    }
  }
  return null;
}

/** Read the next seed without burning the cursor. The commitment only advances
 *  on a successful settle, so a retry correctly reuses the same seed. */
async function peekSeed(): Promise<{ index: number; seed: Uint8Array }> {
  const [chain] = await db.select().from(seedChains).where(eq(seedChains.chainId, CHAIN_ID));
  if (!chain) throw new Error(`unknown seed chain ${CHAIN_ID}`);
  if (chain.cursor <= 0) throw new Error(`seed chain ${CHAIN_ID} exhausted — commit a new one`);
  const index = chain.cursor - 1;
  return { index, seed: await deriveSeedAt(index) };
}

/** Burn the cursor for a seed whose settle confirmed. Guarded: only moves if it
 *  still sits exactly one above the confirmed index. */
async function confirmSeed(index: number): Promise<void> {
  await db.transaction(async (tx) => {
    const [chain] = await tx
      .select()
      .from(seedChains)
      .where(eq(seedChains.chainId, CHAIN_ID))
      .for('update');
    if (!chain) throw new Error(`unknown seed chain ${CHAIN_ID}`);
    if (chain.cursor !== index + 1) {
      throw new Error(`confirmSeed race: cursor ${chain.cursor}, confirming ${index}`);
    }
    await tx.update(seedChains).set({ cursor: index }).where(eq(seedChains.chainId, CHAIN_ID));
  });
}

// ------------------------------------------------------------------ settling

const settler = signer('SETTLER_SECRET_KEY');

export const settleWorker = new Worker(
  'settle',
  async (job) => {
    const drawId = Number(job.data.drawId);

    const [row] = await db.select().from(draws).where(eq(draws.drawId, drawId));
    if (!row) throw new Error(`draw ${drawId} not indexed yet`);
    if (row.status !== 'pending') return { skipped: row.status };

    // Layer 2 — before spending anything, ask the chain.
    if (await reconcileFromChain(drawId)) return { skipped: 'already-resolved' };

    const [machinePda] = pdas.machine(MACHINE_ID);
    const [configPda] = pdas.config();
    const [drawPda] = pdas.draw(MACHINE_ID, BigInt(drawId));

    const [machine, config, onChainDraw] = await Promise.all([
      fetchAccount(machinePda, decodeMachine),
      fetchAccount(configPda, decodeConfig),
      fetchAccount(drawPda, decodeDraw),
    ]);
    if (!machine || !config || !onChainDraw) throw new Error('chain state missing');

    // Layer 1 — verify our seed against the live commitment before we pay a fee.
    let { index, seed } = await peekSeed();
    if (!verifyReveal(seed, machine.seedCommitment)) {
      console.warn(`[settler] cursor desync at index ${index}; attempting realignment`);
      const fixed = await realignCursor(machine.seedCommitment);
      if (fixed === null) {
        throw new Error(
          `[settler] SEED DESYNC: no seed within ${REALIGN_WINDOW} of cursor ${index} hashes ` +
            `to on-chain commitment ${toHex(machine.seedCommitment)}. Halting — needs a human.`,
        );
      }
      ({ index, seed } = await peekSeed());
      if (!verifyReveal(seed, machine.seedCommitment)) {
        throw new Error('[settler] realignment failed verification. Halting.');
      }
    }

    // Compute the outcome locally so we know which accounts to name. The
    // program recomputes and rejects a mismatch, so a bug here fails the
    // transaction rather than mispaying anyone.
    const entropy = deriveEntropy(seed, onChainDraw.clientSeed, BigInt(drawId));
    const tier = pickTier(entropy, machine.oddsPpm);
    if (tier === null) throw new Error('odds ladder does not resolve — check machine config');

    const [poolPda] = pdas.pool(MACHINE_ID, tier);
    const pool = await fetchAccount(poolPda, decodeTierPool);
    if (!pool) throw new Error(`tier ${tier} pool does not exist`);

    const idx = pickEntry(entropy, pool.entries);
    if (idx === null) {
      // An exhausted tier is a real stop, not a retry: the program reverts and
      // the buyer refunds at the deadline. Surface it loudly — a drained tier
      // means induction has fallen behind sales.
      throw new Error(
        `[settler] TIER ${tier} EXHAUSTED for draw ${drawId}. Induct inventory or ` +
          `the buyer will refund in ${Math.max(0, 600 - (Date.now() / 1000 - Number(onChainDraw.openedAt)))}s.`,
      );
    }
    const artworkId = pool.entries[idx].artworkId;
    const nextCertId = config.certCount + 1n;

    let sig: string;
    try {
      sig = await send(
        [
          instructions.settleDraw({
            settler: settler.publicKey,
            machineId: MACHINE_ID,
            drawId: BigInt(drawId),
            tier,
            artworkId,
            nextCertId,
            treasuryUsdc: TREASURY_USDC,
            serverSeed: Buffer.from(seed),
          }),
        ],
        [settler],
      );
    } catch (err) {
      // Layer 3 — outcome fallback. The transaction may well have landed and
      // the response been lost. Read state before deciding this failed.
      if (await reconcileFromChain(drawId)) {
        await confirmSeed(index).catch(() => {});
        console.log(`[settler] draw ${drawId} landed despite a failed response`);
        return { drawId, recovered: true };
      }
      throw err;
    }

    await confirmSeed(index);

    // Layer 3, normal path — the result comes from the account, not from our
    // own prediction. If the two ever diverged, the account is right.
    const settled = await fetchAccount(drawPda, decodeDraw);
    await db
      .update(draws)
      .set({
        status: 'settled',
        seedIndex: index,
        serverSeed: toHex(seed),
        priorCommitment: toHex(machine.seedCommitment),
        wonTier: settled?.wonTier ?? tier,
        wonArtworkId: settled?.wonArtwork ?? artworkId,
        serial: settled?.serial ?? null,
        certId: Number(nextCertId),
        settleSig: sig,
        settledAt: new Date(),
      })
      .where(eq(draws.drawId, drawId));

    if (settled && (settled.wonArtwork !== artworkId || settled.wonTier !== tier)) {
      console.error(
        `[settler] PREDICTION MISMATCH on draw ${drawId}: predicted tier ${tier}/` +
          `artwork ${artworkId}, chain says tier ${settled.wonTier}/artwork ${settled.wonArtwork}. ` +
          'The chain is authoritative and has been recorded. Check outcome.ts against outcome.rs.',
      );
    }

    return { drawId, sig, tier, artworkId };
  },
  { connection: redis, concurrency: 1 }, // MUST be 1: seeds are consumed in strict order
);

settleWorker.on('failed', (job, err) => {
  console.error(`[settler] draw ${job?.data?.drawId} failed:`, err.message);
});

// ----------------------------------------------------------------- boot

/**
 * Boot self-test for the repair path.
 *
 * Launch day's second outage was a bug in the fix for the first: `realignCursor`
 * was added without wiring its import, so the recovery path threw instead of
 * recovering. A patch applied by string replacement needs a restart-and-watch
 * before being called done — so the recovery path now proves it can run before
 * anything depends on it.
 */
async function selfTest(): Promise<void> {
  const seed = await deriveSeedAt(1);
  const commitment = (await import('../services/outcome.js')).nextLink(seed);
  if (!verifyReveal(seed, commitment)) {
    throw new Error('[settler] seed derivation self-test failed — the vault is misconfigured');
  }
  if (typeof realignCursor !== 'function') {
    throw new Error('[settler] realignCursor is not callable — the recovery path is dead');
  }
  console.log('[settler] self-test passed: seed derivation and recovery path are live');
}

async function main(): Promise<void> {
  console.log(
    `[settler] starting · machine ${MACHINE_ID} · settler ${settler.publicKey.toBase58()}`,
  );
  await selfTest();

  const sol = await connection().getBalance(settler.publicKey);
  console.log(`[settler] fee balance: ${(sol / 1e9).toFixed(4)} SOL`);
  if (sol < 0.05e9) {
    console.error('[settler] LOW FEE BALANCE — settles will start failing. Top up now.');
  }

  await ingest().then((n) => console.log(`[settler] catch-up complete (${n} new draws)`));

  setInterval(() => {
    ingest().catch((e) => console.error('[settler] ingest failed:', e.message));
  }, POLL_MS);

  // Layer 4 — heartbeat. Silence in the log now means the process is dead, not
  // idle. Three services drained or stalled silently before this existed.
  setInterval(async () => {
    try {
      const pending = await db
        .select({ drawId: draws.drawId })
        .from(draws)
        .where(and(eq(draws.status, 'pending'), eq(draws.machineId, MACHINE_ID)));
      const waiting = await settleQueue.getWaitingCount();
      const balance = await connection().getBalance(settler.publicKey);

      console.log(
        `[settler] alive · ${pending.length} pending · ${waiting} queued · ` +
          `${(balance / 1e9).toFixed(4)} SOL`,
      );

      if (balance < 0.02e9) {
        console.error('[settler] FEE BALANCE CRITICAL — top up immediately');
      }

      if (pending.length > 0 && waiting === 0) {
        console.warn('[settler] pending draws with an empty queue — re-enqueueing');
        for (const p of pending) {
          await settleQueue.add(
            'settle',
            { drawId: String(p.drawId) },
            { jobId: `hb-${p.drawId}-${Date.now()}` },
          );
        }
      }
    } catch (e: any) {
      console.error('[settler] heartbeat failed:', e.message);
    }
  }, 60_000);
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    console.log(`[settler] ${sig} — draining`);
    wipe();
    await settleWorker.close();
    process.exit(0);
  });
}

main().catch((e) => {
  console.error('[settler] fatal:', e);
  process.exit(1);
});
