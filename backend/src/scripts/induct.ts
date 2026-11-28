/**
 * Induct works into the vault and commit shares to a machine's pools.
 *
 *   npx tsx src/scripts/induct.ts <csv> [--commit] [--dry-run]
 *
 * CSV columns: artwork_id,work_id,title,tier,edition_cap,mark_usd,grade,units
 *
 * Induct in tranches, not all at once. The mainnet migration did exactly this
 * and it was right: a bad row in a batch of five hundred is a long evening,
 * and a tier that drains mid-sale stops draws dead.
 *
 * Two guards the original lacked and wanted:
 *   - a valuation that has expired cannot be committed; the program refuses it
 *   - shares committed plus shares already minted can never exceed the edition
 */

import { readFileSync } from 'node:fs';

import { decodeArtwork, decodeTierPool, toBase, usd } from '../chain/accounts.js';
import { fetchAccount, instructions, pdas, send, signer } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { artworks } from '../db/schema.js';

const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);
/** Marks are refreshed quarterly; the program rejects a stale one. */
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

  const curator = signer('CURATOR_SECRET_KEY');
  console.log(`\n  curator ${curator.publicKey.toBase58()}\n`);

  let registered = 0;
  let committed = 0;

  for (const r of rows) {
    const [artworkPda] = pdas.artwork(r.artworkId);
    const existing = await fetchAccount(artworkPda, decodeArtwork);

    if (!existing) {
      await send(
        [
          instructions.registerArtwork({
            curator: curator.publicKey,
            artworkId: r.artworkId,
            tier: r.tier,
            editionCap: r.editionCap,
            mark: toBase(r.markUsd),
            navExpires,
            workId: r.workId,
          }),
        ],
        [curator],
      );
      registered++;
      console.log(`    registered ${r.workId}`);
    } else {
      // Refresh the mark so the valuation is current before committing.
      await send(
        [
          instructions.updateNav({
            curator: curator.publicKey,
            artworkId: r.artworkId,
            mark: toBase(r.markUsd),
            navExpires,
          }),
        ],
        [curator],
      );
      console.log(`    refreshed  ${r.workId} (mark $${usd(toBase(r.markUsd))})`);
    }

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
        slabUrl: `/slabs/${r.workId}.webp`,
      })
      .onConflictDoUpdate({
        target: artworks.artworkId,
        set: { markBase: toBase(r.markUsd), navExpiresAt: new Date(navExpires * 1000), title: r.title },
      });

    if (commit && r.units > 0) {
      const [poolPda] = pdas.pool(MACHINE_ID, r.tier);
      if (!(await fetchAccount(poolPda, decodeTierPool))) {
        await send(
          [instructions.initTierPool({ curator: curator.publicKey, machineId: MACHINE_ID, tier: r.tier })],
          [curator],
        );
        console.log(`    created tier ${r.tier} pool`);
      }
      await send(
        [
          instructions.commitToPool({
            curator: curator.publicKey,
            machineId: MACHINE_ID,
            tier: r.tier,
            artworkId: r.artworkId,
            units: r.units,
          }),
        ],
        [curator],
      );
      committed += r.units;
      console.log(`    committed  ${r.units} share(s) of ${r.workId} to tier ${r.tier}`);
    }
  }

  console.log(`\n  ${registered} registered · ${committed} share(s) committed`);

  if (commit) {
    for (const tier of [1, 2, 3]) {
      const [poolPda] = pdas.pool(MACHINE_ID, tier);
      const pool = await fetchAccount(poolPda, decodeTierPool);
      if (pool) {
        console.log(
          `  tier ${tier}: depth ${pool.depth}, ${pool.entries.filter((e) => e.remaining > 0).length} work(s)`,
        );
      }
    }
  }

  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb().catch(() => {});
  process.exit(1);
});
