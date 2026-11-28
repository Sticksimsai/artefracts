/**
 * Reconcile the database against the chain.
 *
 * The database is a cache, never the source of truth. This proves it on a
 * schedule, and records every run — including the clean ones, because a ledger
 * nobody watched being kept is worth less than one with discrepancies in it.
 *
 *   npx tsx src/scripts/reconcile-ledger.ts [--fix]
 *
 * Without `--fix` it only reports. With it, the chain wins every disagreement.
 */

import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';

import { decodeConfig, decodeDraw, decodeMachine, DrawStatus } from '../chain/accounts.js';
import { fetchAccount, pdas } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { certificates, draws, reconciliations } from '../db/schema.js';
import { toHex } from '../services/outcome.js';

const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);
const FIX = process.argv.includes('--fix');

const STATUS = ['pending', 'settled', 'refunded'] as const;

async function main(): Promise<void> {
  const [machinePda] = pdas.machine(MACHINE_ID);
  const [configPda] = pdas.config();

  const machine = await fetchAccount(machinePda, decodeMachine);
  const config = await fetchAccount(configPda, decodeConfig);
  if (!machine || !config) throw new Error('the program is not initialised on this cluster');

  const drawsOnChain = Number(machine.drawCount);
  const certsOnChain = Number(config.certCount);

  const dbDraws = await db.select().from(draws).where(eq(draws.machineId, MACHINE_ID));
  const dbCerts = await db.select().from(certificates);

  const discrepancies: { drawId: number; issue: string; chain: string; database: string }[] = [];

  for (let id = 1; id <= drawsOnChain; id++) {
    const [drawPda] = pdas.draw(MACHINE_ID, BigInt(id));
    const onChain = await fetchAccount(drawPda, decodeDraw);
    const row = dbDraws.find((d) => d.drawId === id);

    if (!onChain) {
      discrepancies.push({ drawId: id, issue: 'missing on-chain', chain: 'absent', database: row ? row.status : 'absent' });
      continue;
    }
    const chainStatus = STATUS[onChain.status] ?? 'unknown';

    if (!row) {
      discrepancies.push({ drawId: id, issue: 'missing from database', chain: chainStatus, database: 'absent' });
      if (FIX) {
        await db.insert(draws).values({
          drawId: id,
          machineId: MACHINE_ID,
          user: onChain.user.toBase58(),
          clientSeed: toHex(onChain.clientSeed),
          paidBase: onChain.paid,
          priorCommitment: toHex(onChain.priorCommitment),
          status: chainStatus as 'pending' | 'settled' | 'refunded',
          wonTier: onChain.status === DrawStatus.Settled ? onChain.wonTier : null,
          wonArtworkId: onChain.status === DrawStatus.Settled ? onChain.wonArtwork : null,
          serial: onChain.status === DrawStatus.Settled ? onChain.serial : null,
          serverSeed: onChain.status === DrawStatus.Settled ? toHex(onChain.serverSeed) : null,
          openedAt: new Date(Number(onChain.openedAt) * 1000),
        }).onConflictDoNothing();
      }
      continue;
    }

    if (row.status !== chainStatus) {
      discrepancies.push({ drawId: id, issue: 'status mismatch', chain: chainStatus, database: row.status });
      if (FIX) {
        await db
          .update(draws)
          .set({
            status: chainStatus as 'pending' | 'settled' | 'refunded',
            wonTier: onChain.status === DrawStatus.Settled ? onChain.wonTier : row.wonTier,
            wonArtworkId: onChain.status === DrawStatus.Settled ? onChain.wonArtwork : row.wonArtworkId,
            serial: onChain.status === DrawStatus.Settled ? onChain.serial : row.serial,
            serverSeed: onChain.status === DrawStatus.Settled ? toHex(onChain.serverSeed) : row.serverSeed,
          })
          .where(eq(draws.drawId, id));
      }
      continue;
    }

    // The failure worth catching: a settled draw whose recorded outcome does
    // not match the chain. This is how people end up looking at someone
    // else's artwork on their own certificate.
    if (
      onChain.status === DrawStatus.Settled &&
      (row.wonArtworkId !== onChain.wonArtwork || row.serial !== onChain.serial)
    ) {
      discrepancies.push({
        drawId: id,
        issue: 'outcome mismatch',
        chain: `artwork ${onChain.wonArtwork} serial ${onChain.serial}`,
        database: `artwork ${row.wonArtworkId} serial ${row.serial}`,
      });
      if (FIX) {
        await db
          .update(draws)
          .set({ wonArtworkId: onChain.wonArtwork, serial: onChain.serial, wonTier: onChain.wonTier })
          .where(eq(draws.drawId, id));
      }
    }
  }

  const clean = discrepancies.length === 0;

  await db.insert(reconciliations).values({
    id: randomUUID(),
    certsOnChain,
    certsInDb: dbCerts.length,
    drawsOnChain,
    drawsInDb: dbDraws.length,
    discrepancies,
    clean,
  });

  console.log(`  draws     chain ${drawsOnChain}  ·  database ${dbDraws.length}`);
  console.log(`  certs     chain ${certsOnChain}  ·  database ${dbCerts.length}`);

  if (clean) {
    console.log('\n  clean.');
  } else {
    console.log(`\n  ${discrepancies.length} discrepancy(ies)${FIX ? ', corrected from chain state' : ''}:\n`);
    for (const d of discrepancies) {
      console.log(`    draw ${d.drawId}  ${d.issue}`);
      console.log(`      chain:    ${d.chain}`);
      console.log(`      database: ${d.database}`);
    }
    if (!FIX) console.log('\n  Re-run with --fix to correct these from chain state.');
  }

  await closeDb();
  if (!clean && !FIX) process.exit(1);
}

main().catch(async (e) => {
  console.error(e);
  await closeDb().catch(() => {});
  process.exit(1);
});
