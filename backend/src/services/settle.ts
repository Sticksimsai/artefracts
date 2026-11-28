/**
 * Settling a draw.
 *
 * One database transaction does everything: takes a row lock on the seed
 * chain (so seeds are consumed strictly in order even if two processes run),
 * reveals the next seed, checks it against the current commitment, derives the
 * outcome, issues the certificate, and advances the chain. Either all of it
 * happens or none of it does — the cursor can no longer drift away from the
 * draws, which is the failure the original spent launch day recovering from.
 */

import { and, asc, eq, gt, sql as raw } from 'drizzle-orm';

import { db } from '../db/client.js';
import { artworks, certificates, draws, machines, poolEntries, seedChains } from '../db/schema.js';
import { deriveEntropy, fromHex, pickEntry, pickTier, toHex, verifyReveal } from './outcome.js';
import { deriveSeedAt } from './seedVault.js';

export type Settled =
  | { drawId: number; tier: number; artworkId: number; serial: number; certId: number }
  | { drawId: number; failed: string }
  | null;

/** Settle the oldest pending draw for a machine. Returns null when there is none. */
export async function settleNext(machineId: number, chainId: string): Promise<Settled> {
  return db.transaction(async (tx) => {
    const [chain] = await tx.select().from(seedChains).where(eq(seedChains.chainId, chainId)).for('update');
    if (!chain) throw new Error(`unknown seed chain ${chainId}`);

    const [draw] = await tx
      .select()
      .from(draws)
      .where(and(eq(draws.status, 'pending'), eq(draws.machineId, machineId)))
      .orderBy(asc(draws.drawId))
      .limit(1);
    if (!draw) return null;

    if (chain.cursor <= 0) throw new Error(`seed chain ${chainId} is exhausted — commit a new one`);

    const index = chain.cursor - 1;
    const seed = await deriveSeedAt(index);
    const commitment = fromHex(chain.commitment);
    if (!verifyReveal(seed, commitment)) {
      // Never reveal a seed that does not match what was promised. This means
      // the root or the cursor is wrong, and it needs a human.
      throw new Error(`SEED DESYNC: seed ${index} does not hash to commitment ${chain.commitment}`);
    }

    const [machine] = await tx.select().from(machines).where(eq(machines.machineId, machineId));
    const entropy = deriveEntropy(seed, fromHex(draw.clientSeed), BigInt(draw.drawId));
    const tier = pickTier(entropy, machine.oddsPpm);
    if (tier === null) throw new Error('the odds ladder does not resolve — check the machine config');

    // Fixed ordering matters: the weighted pick walks this list, so anyone
    // re-deriving a draw needs the same order. Artwork id, ascending.
    const entries = await tx
      .select()
      .from(poolEntries)
      .where(and(eq(poolEntries.machineId, machineId), eq(poolEntries.tier, tier)))
      .orderBy(asc(poolEntries.artworkId))
      .for('update');

    const idx = pickEntry(entropy, entries);
    if (idx === null) {
      // An empty class is refunded, never quietly swapped for a lesser prize.
      // The seed is not consumed, so the chain stays intact.
      await tx.update(draws).set({ status: 'failed' }).where(eq(draws.drawId, draw.drawId));
      return { drawId: draw.drawId, failed: `class ${tier} has no shares left` };
    }
    const entry = entries[idx];

    const [art] = await tx
      .update(artworks)
      .set({ minted: raw`${artworks.minted} + 1` })
      .where(eq(artworks.artworkId, entry.artworkId))
      .returning({ minted: artworks.minted, markBase: artworks.markBase });

    await tx
      .update(poolEntries)
      .set({ remaining: entry.remaining - 1 })
      .where(
        and(
          eq(poolEntries.machineId, machineId),
          eq(poolEntries.tier, tier),
          eq(poolEntries.artworkId, entry.artworkId),
          gt(poolEntries.remaining, 0),
        ),
      );

    const now = new Date();
    const [cert] = await tx
      .insert(certificates)
      .values({
        artworkId: entry.artworkId,
        owner: draw.user,
        shares: 1,
        mintValueBase: art.markBase,
        serial: art.minted,
        machineId,
        drawId: draw.drawId,
        mintedAt: now,
      })
      .returning({ certId: certificates.certId });

    await tx
      .update(draws)
      .set({
        status: 'settled',
        seedIndex: index,
        serverSeed: toHex(seed),
        priorCommitment: chain.commitment,
        wonTier: tier,
        wonArtworkId: entry.artworkId,
        serial: art.minted,
        certId: cert.certId,
        settledAt: now,
      })
      .where(eq(draws.drawId, draw.drawId));

    // The revealed seed is the commitment for the next reveal.
    await tx.update(seedChains).set({ cursor: index, commitment: toHex(seed) }).where(eq(seedChains.chainId, chainId));
    await tx
      .update(machines)
      .set({ seedCommitment: toHex(seed), seedCursor: index, drawCount: raw`${machines.drawCount} + 1` })
      .where(eq(machines.machineId, machineId));

    return { drawId: draw.drawId, tier, artworkId: entry.artworkId, serial: art.minted, certId: cert.certId };
  });
}
