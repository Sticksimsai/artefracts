import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

import { decodeDraw, decodeMachine, DrawStatus } from '../../chain/accounts.js';
import { fetchAccount, pdas } from '../../chain/solana.js';
import { db } from '../../db/client.js';
import { artworks, draws } from '../../db/schema.js';
import { deriveEntropy, fromHex, pickTier, toHex, verifyReveal } from '../../services/outcome.js';
import { TIER_NAMES } from './public.js';

const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);

export async function registerVerifyRoutes(app: FastifyInstance): Promise<void> {
  /**
   * The fairness record for a settled draw.
   *
   * Every input needed to reproduce the result, published the moment the draw
   * settles rather than on request. The draw account is never closed on
   * settlement — about 0.0019 SOL of rent per draw — precisely so this stays
   * answerable from the chain forever, without us.
   */
  app.get('/verify/:drawId', async (req) => {
    const drawId = Number((req.params as { drawId: string }).drawId);

    const [drawPda] = pdas.draw(MACHINE_ID, BigInt(drawId));
    const onChain = await fetchAccount(drawPda, decodeDraw);
    if (!onChain) throw Object.assign(new Error('no such draw'), { statusCode: 404 });

    if (onChain.status !== DrawStatus.Settled) {
      return {
        drawId,
        status: DrawStatus[onChain.status],
        clientSeed: toHex(onChain.clientSeed),
        priorCommitment: toHex(onChain.priorCommitment),
        openedAt: new Date(Number(onChain.openedAt) * 1000).toISOString(),
        note:
          'Not settled yet, so the seed is still secret. Ten minutes after opening you can ' +
          'reclaim your payment yourself by calling refund_unsettled — it does not need us.',
      };
    }

    const [machinePda] = pdas.machine(MACHINE_ID);
    const machine = await fetchAccount(machinePda, decodeMachine);

    const serverSeed = Uint8Array.from(onChain.serverSeed);
    const clientSeed = Uint8Array.from(onChain.clientSeed);
    const commitment = Uint8Array.from(onChain.priorCommitment);

    const sealValid = verifyReveal(serverSeed, commitment);
    const entropy = deriveEntropy(serverSeed, clientSeed, BigInt(drawId));
    const recomputedTier = machine ? pickTier(entropy, machine.oddsPpm) : null;

    const [art] = await db
      .select({ workId: artworks.workId, title: artworks.title })
      .from(artworks)
      .where(eq(artworks.artworkId, onChain.wonArtwork));

    return {
      drawId,
      status: 'settled',
      inputs: {
        serverSeed: toHex(serverSeed),
        clientSeed: toHex(clientSeed),
        priorCommitment: toHex(commitment),
        drawId,
      },
      derivation: {
        entropy: toHex(entropy),
        formula: 'keccak256(serverSeed || clientSeed || bigEndianUint64(drawId))',
        tierFrom: 'first 4 bytes, big-endian, modulo 1,000,000, against the published ladder',
        workFrom: 'bytes 4..12, big-endian, weighted across works with shares remaining',
      },
      result: {
        tier: onChain.wonTier,
        tierName: TIER_NAMES[onChain.wonTier],
        artworkId: onChain.wonArtwork,
        workId: art?.workId ?? null,
        title: art?.title ?? null,
        serial: onChain.serial,
      },
      checks: {
        sealValid,
        tierMatches: recomputedTier === onChain.wonTier,
        note: sealValid
          ? 'keccak256(serverSeed) equals the commitment published before this draw was opened.'
          : 'SEAL MISMATCH — this should be impossible. Please tell us.',
      },
      verifyYourself: {
        account: drawPda.toBase58(),
        how:
          'Read the draw account from any Solana RPC and run the formula above. You do not ' +
          'need this endpoint, our server, or our website — only the chain.',
        snippet: '/verify/snippet.js',
      },
    };
  });

  /**
   * A standalone verifier, served as plain JavaScript.
   *
   * Publishing this as a copy-pasteable snippet is the point: a collector
   * should be able to check their own draw without trusting anything of ours.
   */
  app.get('/verify/snippet.js', async (_req, reply) => {
    reply.type('application/javascript');
    return `// Artefracts — verify a draw yourself.
// Needs one dependency: npm i @noble/hashes
import { keccak_256 } from '@noble/hashes/sha3';

const hex = (s) => Uint8Array.from(Buffer.from(s.replace(/^0x/, ''), 'hex'));

export function verify({ serverSeed, clientSeed, priorCommitment, drawId, oddsPpm }) {
  const seed = hex(serverSeed);

  // 1. The seal. keccak(serverSeed) must equal the commitment that was
  //    published before your box was opened. If this fails, nothing else
  //    matters — the seed was substituted.
  const seal = Buffer.from(keccak_256(seed)).toString('hex');
  const sealValid = seal === priorCommitment.replace(/^0x/, '');

  // 2. The outcome.
  const id = new Uint8Array(8);
  new DataView(id.buffer).setBigUint64(0, BigInt(drawId), false);
  const input = new Uint8Array(72);
  input.set(seed, 0);
  input.set(hex(clientSeed), 32);
  input.set(id, 64);
  const entropy = keccak_256(input);

  const roll = new DataView(entropy.buffer, 0, 4).getUint32(0, false) % 1000000;
  let acc = 0, tier = null;
  for (let t = 0; t < oddsPpm.length; t++) {
    acc += oddsPpm[t];
    if (roll < acc) { tier = t; break; }
  }

  return { sealValid, roll, tier };
}
`;
  });

  /** Unsettled draws past the deadline, so anyone can see what is owed. */
  app.get('/verify/stuck', async () => {
    const rows = await db.select().from(draws).where(eq(draws.status, 'pending'));
    const now = Date.now();
    return rows.map((r) => {
      const age = Math.floor((now - r.openedAt.getTime()) / 1000);
      return {
        drawId: r.drawId,
        ageSeconds: age,
        refundable: age >= 600,
        holder: `${r.user.slice(0, 4)}…${r.user.slice(-4)}`,
        action: age >= 600 ? 'call refund_unsettled — no permission from us required' : 'settling',
      };
    });
  });

  /** Sanity: does the published ladder sum to a million? */
  app.get('/verify/odds', async () => {
    const [machinePda] = pdas.machine(MACHINE_ID);
    const machine = await fetchAccount(machinePda, decodeMachine);
    if (!machine) throw Object.assign(new Error('machine not configured'), { statusCode: 503 });
    const sum = machine.oddsPpm.reduce((a, b) => a + b, 0);
    return {
      oddsPpm: machine.oddsPpm,
      sum,
      valid: sum === 1_000_000,
      labels: machine.oddsPpm.map((ppm, i) => ({
        tier: i,
        name: TIER_NAMES[i] || null,
        ppm,
        pct: (ppm / 10_000).toFixed(4) + '%',
        oneIn: ppm > 0 ? Math.round(1_000_000 / ppm) : null,
      })),
      note: 'The program rejects any configuration that does not sum to exactly 1,000,000.',
    };
  });
}

export { fromHex };
