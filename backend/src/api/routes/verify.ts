import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

import { db } from '../../db/client.js';
import { artworks, draws, machines, poolEntries, seedChains } from '../../db/schema.js';
import { deriveEntropy, fromHex, pickTier, toHex, verifyReveal } from '../../services/outcome.js';
import { TIER_NAMES } from './public.js';

const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);

export async function registerVerifyRoutes(app: FastifyInstance): Promise<void> {
  /**
   * The fairness record for a draw: every input needed to reproduce the
   * result, published the moment it settles rather than on request.
   */
  app.get('/verify/:drawId', async (req) => {
    const drawId = Number((req.params as { drawId: string }).drawId);
    if (!Number.isInteger(drawId) || drawId < 1) {
      throw Object.assign(new Error('draw id must be a positive integer'), { statusCode: 400 });
    }
    const [d] = await db.select().from(draws).where(eq(draws.drawId, drawId));
    if (!d) throw Object.assign(new Error('no such draw'), { statusCode: 404 });

    if (d.status !== 'settled' || !d.serverSeed || !d.priorCommitment) {
      return {
        drawId,
        status: d.status,
        clientSeed: d.clientSeed,
        paySig: d.paySig,
        refundSig: d.refundSig,
        openedAt: d.openedAt.toISOString(),
        note:
          d.status === 'refunded'
            ? 'This draw did not settle and the payment was sent back.'
            : 'Not settled yet, so the seed is still secret. A draw that cannot settle within ten minutes is refunded automatically.',
      };
    }

    const [machine] = await db.select().from(machines).where(eq(machines.machineId, d.machineId));
    const [chain] = await db.select().from(seedChains).where(eq(seedChains.machineId, d.machineId));
    const serverSeed = fromHex(d.serverSeed);
    const commitment = fromHex(d.priorCommitment);

    const sealValid = verifyReveal(serverSeed, commitment);
    const entropy = deriveEntropy(serverSeed, fromHex(d.clientSeed), BigInt(drawId));
    const recomputedTier = pickTier(entropy, machine.oddsPpm);

    const [art] = d.wonArtworkId
      ? await db
          .select({ workId: artworks.workId, title: artworks.title, slabUrl: artworks.slabUrl })
          .from(artworks)
          .where(eq(artworks.artworkId, d.wonArtworkId))
      : [];

    return {
      drawId,
      status: 'settled',
      inputs: {
        serverSeed: d.serverSeed,
        clientSeed: d.clientSeed,
        priorCommitment: d.priorCommitment,
        drawId,
      },
      derivation: {
        entropy: toHex(entropy),
        formula: 'keccak256(serverSeed || clientSeed || bigEndianUint64(drawId))',
        tierFrom: 'first 4 bytes, big-endian, modulo 1,000,000, against the published ladder',
        workFrom: 'bytes 4..12, big-endian, weighted across works with shares remaining, in artwork-id order',
      },
      result: {
        tier: d.wonTier,
        tierName: d.wonTier != null ? TIER_NAMES[d.wonTier] : null,
        artworkId: d.wonArtworkId,
        workId: art?.workId ?? null,
        title: art?.title ?? null,
        slabUrl: art?.slabUrl ?? null,
        serial: d.serial,
        certId: d.certId,
      },
      checks: {
        sealValid,
        tierMatches: recomputedTier === d.wonTier,
        note: sealValid
          ? 'keccak256(serverSeed) equals the commitment that stood before this draw.'
          : 'SEAL MISMATCH — this should be impossible. Please tell us.',
      },
      onChain: {
        // Your payment, with your seed in its memo — proof of what you contributed and when.
        paySig: d.paySig,
        // The memo transaction that published the chain's original commitment.
        commitSig: chain?.committedSig ?? null,
        rootCommitment: chain?.rootCommitment ?? null,
        how:
          'Your seed is in the memo of your payment. The original commitment is in the memo of the ' +
          'commit transaction. Every revealed seed since (GET /verify/chain) hashes to the one ' +
          'before it, back to that commitment.',
      },
    };
  });

  /**
   * Every seed revealed so far, newest first. Each hashes to the commitment
   * the draw before it left behind, all the way back to the commitment that
   * was published on-chain before the first box.
   */
  app.get('/verify/chain', async () => {
    const [chain] = await db.select().from(seedChains).where(eq(seedChains.machineId, MACHINE_ID));
    const rows = await db
      .select({
        drawId: draws.drawId,
        seedIndex: draws.seedIndex,
        serverSeed: draws.serverSeed,
        priorCommitment: draws.priorCommitment,
      })
      .from(draws)
      .where(eq(draws.status, 'settled'))
      .orderBy(asc(draws.drawId));
    return {
      rootCommitment: chain?.rootCommitment ?? null,
      commitSig: chain?.committedSig ?? null,
      currentCommitment: chain?.commitment ?? null,
      reveals: rows,
    };
  });

  /** The pool as it stands, in the order the weighted pick walks it. */
  app.get('/verify/pool/:tier', async (req) => {
    const tier = Number((req.params as { tier: string }).tier);
    return db
      .select({ artworkId: poolEntries.artworkId, weight: poolEntries.weight, remaining: poolEntries.remaining })
      .from(poolEntries)
      .where(eq(poolEntries.tier, tier))
      .orderBy(asc(poolEntries.artworkId));
  });

  /** Draws that are waiting or were refunded, so anyone can see what is owed. */
  app.get('/verify/stuck', async () => {
    const rows = await db.select().from(draws).where(eq(draws.status, 'pending'));
    const now = Date.now();
    return rows.map((r) => ({
      drawId: r.drawId,
      ageSeconds: Math.floor((now - r.openedAt.getTime()) / 1000),
      holder: `${r.user.slice(0, 4)}…${r.user.slice(-4)}`,
    }));
  });
}
