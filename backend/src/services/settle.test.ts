/**
 * Settlement against a real Postgres.
 *
 * Skipped unless DATABASE_URL is set (CI provides one). It wipes the tables it
 * uses, so never point it at a database you care about.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

const enabled = Boolean(process.env.DATABASE_URL) && process.env.ALLOW_DESTRUCTIVE_TESTS === '1';

process.env.SEED_PROVIDER = 'env';
process.env.SEED_ROOT = '11'.repeat(32);

const LENGTH = 200;
const ODDS = [0, 978_392, 19_608, 2_000, 0];

test('settlement', { skip: !enabled && 'set DATABASE_URL and ALLOW_DESTRUCTIVE_TESTS=1' }, async (t) => {
  const { db, closeDb, sql } = await import('../db/client.js');
  const s = await import('../db/schema.js');
  const { settleNext } = await import('./settle.js');
  const { deriveSeedAt } = await import('./seedVault.js');
  const o = await import('./outcome.js');
  const { eq, asc } = await import('drizzle-orm');

  before(async () => {
    await sql`truncate draws, certificates, pool_entries, artworks, machines, seed_chains restart identity`;
    await db.insert(s.machines).values({ machineId: 1, name: 'test', priceBase: 25_000_000n, oddsPpm: ODDS, active: true });
    const far = new Date(Date.now() + 86_400_000);
    await db.insert(s.artworks).values([
      { artworkId: 1, workId: 'C-1', title: 'Common one', tier: 1, editionCap: 300, markBase: 17_500_000n, navExpiresAt: far },
      { artworkId: 2, workId: 'C-2', title: 'Common two', tier: 1, editionCap: 300, markBase: 17_500_000n, navExpiresAt: far },
      { artworkId: 3, workId: 'R-1', title: 'Rarity', tier: 2, editionCap: 25, markBase: 52_500_000n, navExpiresAt: far },
    ]);
    await db.insert(s.poolEntries).values([
      { machineId: 1, tier: 1, artworkId: 1, weight: 100, remaining: 30 },
      { machineId: 1, tier: 1, artworkId: 2, weight: 100, remaining: 30 },
      { machineId: 1, tier: 2, artworkId: 3, weight: 100, remaining: 5 },
    ]);
    const commitment = o.toHex(await deriveSeedAt(LENGTH));
    await db.insert(s.seedChains).values({
      chainId: 'test', machineId: 1, commitment, rootCommitment: commitment,
      startIndex: LENGTH, cursor: LENGTH, provider: 'env', active: true,
    });
  });

  after(async () => {
    await closeDb();
  });

  const open = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await db.insert(s.draws).values({
        paySig: `sig-${Date.now()}-${Math.random()}`,
        machineId: 1,
        user: 'Buyer1111111111111111111111111111111111111111',
        clientSeed: o.toHex(o.nextLink(new Uint8Array(32).fill(i + 1))),
        paidBase: 25_000_000n,
        openedAt: new Date(),
      });
    }
  };

  await t.test('returns null when nothing is pending', async () => {
    assert.equal(await settleNext(1, 'test'), null);
  });

  await t.test('settles in order and every reveal chains back to the root commitment', async () => {
    await open(40);
    let n = 0;
    while (await settleNext(1, 'test')) n++;
    assert.equal(n, 40);

    const rows = await db.select().from(s.draws).where(eq(s.draws.status, 'settled')).orderBy(asc(s.draws.drawId));
    assert.equal(rows.length, 40);

    const [chain] = await db.select().from(s.seedChains);
    let expected = chain.rootCommitment;
    for (const d of rows) {
      // The seal: this draw's seed hashes to the commitment that stood before it.
      assert.equal(d.priorCommitment, expected, `draw ${d.drawId} prior commitment`);
      assert.ok(o.verifyReveal(o.fromHex(d.serverSeed!), o.fromHex(d.priorCommitment!)));
      // The outcome: recomputed from published inputs alone.
      const e = o.deriveEntropy(o.fromHex(d.serverSeed!), o.fromHex(d.clientSeed), BigInt(d.drawId));
      assert.equal(o.pickTier(e, ODDS), d.wonTier, `draw ${d.drawId} tier`);
      expected = d.serverSeed!;
    }
    assert.equal(chain.commitment, expected);
    assert.equal(chain.cursor, LENGTH - 40);
  });

  await t.test('issues one certificate per draw with unique serials and matching inventory', async () => {
    const certs = await db.select().from(s.certificates);
    assert.equal(certs.length, 40);
    const keys = new Set(certs.map((c) => `${c.artworkId}:${c.serial}`));
    assert.equal(keys.size, 40, 'a serial was issued twice');

    const arts = await db.select().from(s.artworks);
    const pools = await db.select().from(s.poolEntries);
    for (const a of arts) {
      const issued = certs.filter((c) => c.artworkId === a.artworkId).length;
      assert.equal(a.minted, issued);
      const p = pools.find((x) => x.artworkId === a.artworkId)!;
      const start = a.tier === 1 ? 30 : 5;
      assert.equal(p.remaining, start - issued);
    }
  });

  await t.test('an empty class fails the draw without consuming a seed', async () => {
    await db.update(s.poolEntries).set({ remaining: 0 });
    const [before] = await db.select().from(s.seedChains);
    await open(1);
    const r = await settleNext(1, 'test');
    assert.ok(r && 'failed' in r);
    const [after] = await db.select().from(s.seedChains);
    assert.equal(after.cursor, before.cursor);
    assert.equal(after.commitment, before.commitment);
    const [d] = await db.select().from(s.draws).where(eq(s.draws.drawId, r!.drawId));
    assert.equal(d.status, 'failed');
  });

  await t.test('two settlers at once never reveal the same seed', async () => {
    await db.update(s.poolEntries).set({ remaining: 50 });
    await open(20);
    const worker = async () => {
      let n = 0;
      while (await settleNext(1, 'test')) n++;
      return n;
    };
    const [a, b] = await Promise.all([worker(), worker()]);
    assert.equal(a + b, 20);
    const rows = await db.select().from(s.draws).where(eq(s.draws.status, 'settled'));
    const idx = rows.map((r) => r.seedIndex);
    assert.equal(new Set(idx).size, idx.length, 'a seed index was used twice');
  });

  await t.test('refuses to reveal when the commitment does not match', async () => {
    await db.update(s.seedChains).set({ commitment: '0x' + 'ab'.repeat(32) });
    await open(1);
    await assert.rejects(() => settleNext(1, 'test'), /SEED DESYNC/);
    const pending = await db.select().from(s.draws).where(eq(s.draws.status, 'pending'));
    assert.equal(pending.length, 1, 'the draw must stay pending, not be settled or lost');
  });
});
