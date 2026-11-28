import { desc, eq, isNotNull, sql as raw } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';

import { decodeMachine, decodeTierPool, usd } from '../../chain/accounts.js';
import { escrowUsdcFor, fetchAccount, pdas } from '../../chain/solana.js';
import { db } from '../../db/client.js';
import { artworks, certificates, deskTrades, draws, machines, redemptions } from '../../db/schema.js';
import { toHex } from '../../services/outcome.js';

const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);

/** Published ladder labels. Indices 0 and 4 are unused in Season I. */
export const TIER_NAMES = ['', 'COMMON', 'RARITY', 'CROWN', ''] as const;

export async function registerPublicRoutes(app: FastifyInstance): Promise<void> {
  /**
   * The cabinet. Everything the machine page needs, including the odds and the
   * commitment, so a visitor can see the ladder before paying for anything.
   */
  app.get('/machines/:id', async (req) => {
    const id = Number((req.params as { id: string }).id);
    const [row] = await db.select().from(machines).where(eq(machines.machineId, id));
    if (!row) throw Object.assign(new Error('no such machine'), { statusCode: 404 });

    const [machinePda] = pdas.machine(id);
    const onChain = await fetchAccount(machinePda, decodeMachine);

    const pools = await Promise.all(
      [1, 2, 3].map(async (tier) => {
        const [poolPda] = pdas.pool(id, tier);
        const pool = await fetchAccount(poolPda, decodeTierPool);
        return {
          tier,
          name: TIER_NAMES[tier],
          depth: pool ? Number(pool.depth) : 0,
          works: pool ? pool.entries.filter((e) => e.remaining > 0).length : 0,
        };
      }),
    );

    return {
      machineId: id,
      name: row.name,
      price: usd(onChain?.price ?? row.priceBase),
      priceBase: String(onChain?.price ?? row.priceBase),
      active: onChain?.active ?? row.active,
      version: onChain?.version ?? row.version,
      oddsPpm: onChain?.oddsPpm ?? row.oddsPpm,
      // Published, not inferred. The house edge was conceded on day one and
      // every later honesty decision followed from having done so.
      publishedEv: {
        ratio: row.publishedEvRatio,
        display: `$${(Number(onChain?.price ?? row.priceBase) / 1e6 * row.publishedEvRatio).toFixed(2)} on a $${(Number(onChain?.price ?? row.priceBase) / 1e6).toFixed(0)} box`,
      },
      fairness: {
        commitment: onChain ? toHex(onChain.seedCommitment) : row.seedCommitment,
        seedsRemaining: onChain ? Number(onChain.seedCursor) : row.seedCursor,
        construction: 'keccak256 hash chain, revealed in reverse',
        verify: 'keccak256(serverSeed) must equal the commitment published before your draw',
      },
      pools,
      escrow: escrowUsdcFor(id).toBase58(),
    };
  });

  /** The floor: a live feed of settled draws. */
  app.get('/draws', async (req) => {
    const q = req.query as { limit?: string; tier?: string; user?: string };
    const limit = Math.min(Number(q.limit ?? 50), 200);

    const rows = await db
      .select({
        drawId: draws.drawId,
        user: draws.user,
        tier: draws.wonTier,
        artworkId: draws.wonArtworkId,
        serial: draws.serial,
        certId: draws.certId,
        settledAt: draws.settledAt,
        workId: artworks.workId,
        title: artworks.title,
        markBase: artworks.markBase,
        slabUrl: artworks.slabUrl,
      })
      .from(draws)
      .leftJoin(artworks, eq(draws.wonArtworkId, artworks.artworkId))
      .where(eq(draws.status, 'settled'))
      .orderBy(desc(draws.drawId))
      .limit(limit);

    return rows
      .filter((r) => (q.tier ? r.tier === Number(q.tier) : true))
      .filter((r) => (q.user ? r.user === q.user : true))
      .map((r) => ({
        drawId: r.drawId,
        // Truncated, not hashed: collectors recognise their own key, and a
        // full key on a public feed is an invitation to be targeted.
        holder: r.user ? `${r.user.slice(0, 4)}…${r.user.slice(-4)}` : null,
        tier: r.tier,
        tierName: r.tier != null ? TIER_NAMES[r.tier] : null,
        workId: r.workId,
        title: r.title,
        serial: r.serial,
        certId: r.certId,
        mark: r.markBase ? usd(r.markBase) : null,
        slabUrl: r.slabUrl,
        settledAt: r.settledAt,
      }));
  });

  /**
   * The transparency page.
   *
   * Publishes observed frequencies against published odds, which nobody else
   * does, with the caveat that small samples drift. Deliberately absent:
   * revenue as a headline number — Artefracts is a studio, not a fund.
   */
  app.get('/transparency', async () => {
    const [row] = await db.select().from(machines).where(eq(machines.machineId, MACHINE_ID));
    const odds = (row?.oddsPpm ?? []) as number[];

    const [totals] = await db
      .select({
        pulls: raw<number>`count(*)::int`,
        collectors: raw<number>`count(distinct ${draws.user})::int`,
      })
      .from(draws)
      .where(eq(draws.status, 'settled'));

    const byTier = await db
      .select({ tier: draws.wonTier, n: raw<number>`count(*)::int` })
      .from(draws)
      .where(eq(draws.status, 'settled'))
      .groupBy(draws.wonTier);

    const [certs] = await db
      .select({ n: raw<number>`count(*)::int` })
      .from(certificates);
    const [claims] = await db
      .select({ n: raw<number>`count(*)::int` })
      .from(redemptions);

    const n = totals?.pulls ?? 0;
    const observed = [1, 2, 3].map((tier) => {
      const hit = byTier.find((b) => b.tier === tier)?.n ?? 0;
      return {
        tier,
        name: TIER_NAMES[tier],
        publishedPpm: odds[tier] ?? 0,
        publishedPct: ((odds[tier] ?? 0) / 10_000).toFixed(4) + '%',
        observed: hit,
        observedPct: n > 0 ? ((hit / n) * 100).toFixed(4) + '%' : null,
      };
    });

    return {
      pulls: n,
      collectors: totals?.collectors ?? 0,
      certificates: certs?.n ?? 0,
      physicalClaims: claims?.n ?? 0,
      odds: observed,
      caveat:
        'Observed frequencies drift on small samples. A tier that has not appeared yet has not ' +
        'been withheld — at these odds, absence over a few hundred pulls is the expected case.',
      note:
        'We do not publish revenue as a headline number. Artefracts is a studio, not a fund.',
    };
  });

  /** Desk float and reserve balances, as public addresses anyone can check. */
  app.get('/funds', async () => {
    const [sum] = await db
      .select({ paid: raw<string>`coalesce(sum(${deskTrades.paidBase}), 0)::text` })
      .from(deskTrades);

    return {
      deskFloat: process.env.DESK_USDC_ACCOUNT ?? null,
      reserve: process.env.RESERVE_USDC_ACCOUNT ?? null,
      treasury: process.env.TREASURY_USDC_ACCOUNT ?? null,
      escrow: escrowUsdcFor(MACHINE_ID).toBase58(),
      paidOutByDesk: usd(BigInt(sum?.paid ?? '0')),
      note:
        'These are addresses, not assurances. The desk float is a public account and the refund ' +
        'path does not need us alive — both are structural rather than promises.',
    };
  });

  /** The collection. Everything inducted, with marks and depth. */
  app.get('/collection', async (req) => {
    const q = req.query as { tier?: string; limit?: string; offset?: string };
    const limit = Math.min(Number(q.limit ?? 100), 600);
    const offset = Number(q.offset ?? 0);

    const rows = await db
      .select()
      .from(artworks)
      .orderBy(artworks.tier, artworks.workId)
      .limit(limit)
      .offset(offset);

    return rows
      .filter((r) => (q.tier ? r.tier === Number(q.tier) : true))
      .map((r) => ({
        artworkId: r.artworkId,
        workId: r.workId,
        title: r.title,
        tier: r.tier,
        tierName: TIER_NAMES[r.tier],
        grade: r.grade,
        editionCap: r.editionCap,
        minted: r.minted,
        mark: usd(r.markBase),
        acquired: r.acquired,
        slabUrl: r.slabUrl,
        imageUrl: r.imageUrl,
      }));
  });

  /** One work, by its published id — the `/w/{workId}` page. */
  app.get('/works/:workId', async (req) => {
    const { workId } = req.params as { workId: string };
    const [row] = await db.select().from(artworks).where(eq(artworks.workId, workId));
    if (!row) throw Object.assign(new Error('no such work'), { statusCode: 404 });

    const holders = await db
      .select({ serial: certificates.serial, owner: certificates.owner, redeemed: certificates.redeemed })
      .from(certificates)
      .where(eq(certificates.artworkId, row.artworkId))
      .orderBy(certificates.serial);

    return {
      artworkId: row.artworkId,
      workId: row.workId,
      title: row.title,
      tier: row.tier,
      tierName: TIER_NAMES[row.tier],
      grade: row.grade,
      editionCap: row.editionCap,
      minted: row.minted,
      mark: usd(row.markBase),
      deskBid: usd((row.markBase * 80n) / 100n),
      navExpiresAt: row.navExpiresAt,
      acquired: row.acquired,
      provenance: row.provenance,
      slabUrl: row.slabUrl,
      imageUrl: row.imageUrl,
      edition: holders.map((h) => ({
        serial: h.serial,
        holder: `${h.owner.slice(0, 4)}…${h.owner.slice(-4)}`,
        redeemed: h.redeemed,
      })),
    };
  });

  /** Headline numbers for the landing page. */
  app.get('/stats', async () => {
    const [d] = await db
      .select({ pulls: raw<number>`count(*)::int` })
      .from(draws)
      .where(eq(draws.status, 'settled'));
    const [c] = await db.select({ certs: raw<number>`count(*)::int` }).from(certificates);
    const [w] = await db.select({ works: raw<number>`count(*)::int` }).from(artworks);
    const [claimed] = await db
      .select({ n: raw<number>`count(*)::int` })
      .from(certificates)
      .where(eq(certificates.redeemed, true));

    return {
      pulls: d?.pulls ?? 0,
      certificates: c?.certs ?? 0,
      works: w?.works ?? 0,
      redeemed: claimed?.n ?? 0,
    };
  });
}
