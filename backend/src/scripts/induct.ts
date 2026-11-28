/**
 * Induct works into the vault and commit shares to a machine's pools.
 *
 *   npx tsx src/scripts/induct.ts <csv> [--commit] [--dry-run] [--slabs]
 *
 * --slabs records /slabs/<work_id>.webp as each work's image. Leave it off
 * until those files are actually deployed.
 *
 * CSV columns: artwork_id,work_id,title,tier,edition_cap,mark_usd,grade,units
 *
 * Induct in tranches, not all at once. The mainnet migration did exactly this
 * and it was right: a bad row in a batch of five hundred is a long evening,
 * and a tier that drains mid-sale stops draws dead.
 *
 * Guard: shares committed plus shares already issued can never exceed the
 * edition.
 */

import { readFileSync } from 'node:fs';

import { and, eq, sql as raw } from 'drizzle-orm';

import { MACHINE_ID } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { artworks, poolEntries } from '../db/schema.js';
import { toBase } from '../services/money.js';

/** Marks are refreshed quarterly. */
const NAV_DAYS = Number(process.env.NAV_VALID_DAYS ?? 90);

interface Row {
  artworkId: number;
  workId: string;
  title: string;
  tier: number;
  editionCap: number;
  markUsd: number;
  grade: string;
  units: number;
}

function parse(path: string): Row[] {
  const lines = readFileSync(path, 'utf8').trim().split('\n');
  const header = lines[0].split(',').map((h) => h.trim());
  const idx = (name: string) => {
    const i = header.indexOf(name);
    if (i === -1) throw new Error(`csv is missing the "${name}" column`);
    return i;
  };
  const cols = {
    artworkId: idx('artwork_id'),
    workId: idx('work_id'),
    title: idx('title'),
    tier: idx('tier'),
    editionCap: idx('edition_cap'),
    markUsd: idx('mark_usd'),
    grade: header.indexOf('grade'),
    units: header.indexOf('units'),
  };

  return lines.slice(1).filter(Boolean).map((line, n) => {
    // Titles contain commas, so respect simple double-quoting.
    const cells = line.match(/("([^"]*)")|([^,]+)/g)?.map((c) => c.replace(/^"|"$/g, '').trim()) ?? [];
    const row: Row = {
      artworkId: Number(cells[cols.artworkId]),
      workId: cells[cols.workId],
      title: cells[cols.title],
      tier: Number(cells[cols.tier]),
      editionCap: Number(cells[cols.editionCap]),
      markUsd: Number(cells[cols.markUsd]),
      grade: cols.grade >= 0 ? cells[cols.grade] : '',
      units: cols.units >= 0 ? Number(cells[cols.units]) : Number(cells[cols.editionCap]),
    };
    if (!Number.isInteger(row.artworkId) || row.artworkId < 1) {
      throw new Error(`row ${n + 2}: bad artwork_id`);
    }
    if (row.tier < 1 || row.tier > 3) throw new Error(`row ${n + 2}: tier must be 1, 2 or 3`);
    if (!(row.markUsd > 0)) throw new Error(`row ${n + 2}: mark must be positive`);
    if (row.units > row.editionCap) {
      throw new Error(`row ${n + 2}: ${row.units} units exceeds the edition of ${row.editionCap}`);
    }
    if (row.workId.length > 16) throw new Error(`row ${n + 2}: work_id must fit in 16 bytes`);
    return row;
  });
}

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) {
    console.error('usage: induct.ts <csv> [--commit] [--dry-run]');
    process.exit(1);
  }
  const commit = process.argv.includes('--commit');
  const dryRun = process.argv.includes('--dry-run');
  const slabs = process.argv.includes('--slabs');

  const rows = parse(path);
  const navExpires = Math.floor(Date.now() / 1000) + NAV_DAYS * 86_400;

  console.log(`  ${rows.length} row(s) · marks valid for ${NAV_DAYS} days\n`);
  for (const r of rows) {
    console.log(
      `    ${r.workId.padEnd(10)} tier ${r.tier}  ed ${String(r.editionCap).padStart(4)}  ` +
        `mark $${r.markUsd.toFixed(2).padStart(8)}  units ${String(r.units).padStart(4)}  ${r.title}`,
    );
  }

  if (dryRun) {
    console.log('\n  dry run — nothing sent.');
    await closeDb();
    return;
  }

  let registered = 0;
  let committed = 0;

  for (const r of rows) {
    const [existing] = await db.select().from(artworks).where(eq(artworks.artworkId, r.artworkId));

    await db
      .insert(artworks)
      .values({
        artworkId: r.artworkId,
        workId: r.workId,
        title: r.title,
        tier: r.tier,
        editionCap: r.editionCap,
        markBase: toBase(r.markUsd),
        navExpiresAt: new Date(navExpires * 1000),
        grade: r.grade || null,
        // Only claim an image exists when told one does. A broken image on a
        // certificate is worse than an honest blank slab.
        slabUrl: slabs ? `/slabs/${r.workId}.webp` : null,
      })
      .onConflictDoUpdate({
        target: artworks.artworkId,
        set: { markBase: toBase(r.markUsd), navExpiresAt: new Date(navExpires * 1000), title: r.title },
      });
    if (!existing) registered++;

    if (commit && r.units > 0) {
      const [pool] = await db
        .select()
        .from(poolEntries)
        .where(and(eq(poolEntries.machineId, MACHINE_ID), eq(poolEntries.artworkId, r.artworkId)));

      // Shares in the pool plus shares already issued can never exceed the edition.
      const already = (pool?.remaining ?? 0) + (existing?.minted ?? 0);
      if (already + r.units > r.editionCap) {
        throw new Error(
          `${r.workId}: ${already} share(s) already committed or issued; adding ${r.units} ` +
            `would exceed the edition of ${r.editionCap}`,
        );
      }

      await db
        .insert(poolEntries)
        .values({ machineId: MACHINE_ID, tier: r.tier, artworkId: r.artworkId, weight: existing?.weight ?? 100, remaining: r.units })
        .onConflictDoUpdate({
          target: [poolEntries.machineId, poolEntries.tier, poolEntries.artworkId],
          set: { remaining: (pool?.remaining ?? 0) + r.units },
        });
      committed += r.units;
    }
  }

  console.log(`\n  ${registered} new work(s) · ${committed} share(s) committed`);

  if (commit) {
    const depth = await db
      .select({
        tier: poolEntries.tier,
        depth: raw<number>`coalesce(sum(${poolEntries.remaining}), 0)::int`,
        works: raw<number>`count(*)::int`,
      })
      .from(poolEntries)
      .where(eq(poolEntries.machineId, MACHINE_ID))
      .groupBy(poolEntries.tier);
    for (const d of depth) console.log(`  class ${d.tier}: depth ${d.depth}, ${d.works} work(s)`);
  }

  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb().catch(() => {});
  process.exit(1);
});
