/**
 * Settler worker.
 *
 * A loop, not a queue. Every tick it:
 *
 *   1. polls the treasury account for payments the API was never told about
 *   2. settles pending draws, oldest first, one database transaction each
 *   3. refunds anything that could not be drawn, or has waited past the deadline
 *
 * FAILURE MODE THAT MATTERS: if this stops, people have paid and received
 * nothing — and in this design they cannot refund themselves. So it heartbeats
 * every minute (silence means dead, not idle), the watchdog checks for stuck
 * draws from outside, and overdue draws are refunded automatically as soon as
 * the worker is back.
 *
 * Safe to restart at any moment: settlement is atomic, and the seed chain row
 * is locked per draw, so even two copies running by accident cannot reveal one
 * seed twice. Run one anyway.
 */

import { PublicKey } from '@solana/web3.js';
import { and, eq, inArray, lt, or } from 'drizzle-orm';

import { connection, MACHINE_ID, recentTreasurySignatures, sendUsdc, signer } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { draws, seedChains } from '../db/schema.js';
import { ingestPayment } from '../services/boxes.js';
import { nextLink, verifyReveal } from '../services/outcome.js';
import { deriveSeedAt, wipe } from '../services/seedVault.js';
import { settleNext } from '../services/settle.js';

const TICK_MS = Number(process.env.SETTLER_POLL_MS ?? 2_000);
const SCAN_EVERY = 5; // poll the treasury every fifth tick
const REFUND_AFTER_MS = 10 * 60 * 1000;

const desk = signer('DESK_SECRET_KEY');
const seen = new Set<string>();
let halted: string | null = null;

async function scanTreasury(): Promise<void> {
  for (const sig of await recentTreasurySignatures(50)) {
    if (seen.has(sig)) continue;
    const r = await ingestPayment(sig);
    seen.add(sig);
    if ('ignored' in r) console.log(`[settler] ignored ${sig.slice(0, 12)}…: ${r.ignored}`);
    else if (r.fresh) console.log(`[settler] found unreported payment -> draw ${r.drawId}`);
  }
  if (seen.size > 5_000) seen.clear();
}

async function settleAll(): Promise<void> {
  if (halted) return;
  for (;;) {
    let r;
    try {
      const [chain] = await db
        .select({ chainId: seedChains.chainId })
        .from(seedChains)
        .where(and(eq(seedChains.machineId, MACHINE_ID), eq(seedChains.active, true)));
      if (!chain) return; // nothing committed yet; pending draws refund at the deadline
      r = await settleNext(MACHINE_ID, chain.chainId);
    } catch (e) {
      const msg = (e as Error).message;
      if (/SEED DESYNC|exhausted/.test(msg)) {
        // Stop revealing rather than guess. Pending draws refund at the deadline.
        halted = msg;
        console.error(`[settler] HALTED: ${msg}`);
      } else {
        console.error('[settler] settle failed:', msg);
      }
      return;
    }
    if (!r) return;
    if ('failed' in r) console.warn(`[settler] draw ${r.drawId} cannot be drawn (${r.failed}) — refunding`);
    else console.log(`[settler] draw ${r.drawId} -> class ${r.tier}, artwork ${r.artworkId} #${r.serial}, cert ${r.certId}`);
  }
}

/**
 * Refunds. A draw is refunded if it could not be drawn, or if it is still
 * pending ten minutes after payment. The row is marked refunded *before* the
 * transfer is sent, under a guard on its current status, so a crash or a
 * second process cannot pay the same refund twice; if the send fails the mark
 * is undone and it is retried next tick.
 */
async function refundDue(): Promise<void> {
  const cutoff = new Date(Date.now() - REFUND_AFTER_MS);
  const due = await db
    .select()
    .from(draws)
    .where(or(eq(draws.status, 'failed'), and(eq(draws.status, 'pending'), lt(draws.openedAt, cutoff))));

  for (const d of due) {
    const claimed = await db
      .update(draws)
      .set({ status: 'refunded' })
      .where(and(eq(draws.drawId, d.drawId), inArray(draws.status, ['failed', 'pending'])))
      .returning({ drawId: draws.drawId });
    if (claimed.length === 0) continue;

    try {
      const sig = await sendUsdc(desk, new PublicKey(d.user), d.paidBase, `artefracts:refund:${d.drawId}`);
      await db.update(draws).set({ refundSig: sig }).where(eq(draws.drawId, d.drawId));
      console.log(`[settler] refunded draw ${d.drawId} — ${sig}`);
    } catch (e) {
      await db.update(draws).set({ status: 'failed' }).where(eq(draws.drawId, d.drawId));
      console.error(`[settler] REFUND FAILED for draw ${d.drawId}: ${(e as Error).message}`);
    }
  }
}

async function main(): Promise<void> {
  console.log(`[settler] starting · machine ${MACHINE_ID} · desk ${desk.publicKey.toBase58()}`);

  // Prove the seed vault works before anything depends on it.
  const s = await deriveSeedAt(1);
  if (!verifyReveal(s, nextLink(s))) throw new Error('seed derivation self-test failed');

  let tick = 0;
  let running = false;
  setInterval(async () => {
    if (running) return; // never overlap ticks
    running = true;
    try {
      if (tick++ % SCAN_EVERY === 0) await scanTreasury();
      await settleAll();
      await refundDue();
    } catch (e) {
      console.error('[settler] tick failed:', (e as Error).message);
    } finally {
      running = false;
    }
  }, TICK_MS);

  // Heartbeat. Silence in the log means the process is dead, not idle.
  setInterval(async () => {
    try {
      const pending = await db.select({ id: draws.drawId }).from(draws).where(eq(draws.status, 'pending'));
      const sol = (await connection().getBalance(desk.publicKey)) / 1e9;
      console.log(
        `[settler] alive · ${pending.length} pending · desk ${sol.toFixed(4)} SOL` +
          (halted ? ` · HALTED: ${halted}` : ''),
      );
      if (sol < 0.02) console.error('[settler] DESK SOL CRITICAL — refunds and buybacks will fail');
    } catch (e) {
      console.error('[settler] heartbeat failed:', (e as Error).message);
    }
  }, 60_000);
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, async () => {
    console.log(`[settler] ${sig} — stopping`);
    wipe();
    await closeDb().catch(() => {});
    process.exit(0);
  });
}

main().catch((e) => {
  console.error('[settler] fatal:', e);
  process.exit(1);
});
