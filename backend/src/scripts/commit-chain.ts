/**
 * Publish a seed chain's commitment and record the chain.
 *
 *   npm run commit:chain -- <commitment> <length>
 *
 * Sends a memo transaction from the desk wallet carrying the commitment, so it
 * is public and timestamped on-chain before any box is sold — that timestamp
 * is what makes "we committed first" checkable by anyone. Then writes the
 * chain to Postgres as the active one.
 *
 * Refuses to run while draws are pending: replacing the chain under them would
 * leave their draws unverifiable.
 */

import { and, eq } from 'drizzle-orm';

import { MACHINE_ID, sendMemo, signer } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { draws, machines, seedChains } from '../db/schema.js';
import { fromHex, toHex } from '../services/outcome.js';
import { providerName } from '../services/seedVault.js';

async function main(): Promise<void> {
  const [commitmentHex, lengthArg] = process.argv.slice(2);
  if (!commitmentHex || !lengthArg) {
    console.error('usage: commit-chain <commitment> <length>');
    process.exit(1);
  }
  const commitment = toHex(fromHex(commitmentHex));
  const length = Number(lengthArg);
  const chainId = commitment.slice(2, 18);

  const pending = await db
    .select({ drawId: draws.drawId })
    .from(draws)
    .where(and(eq(draws.status, 'pending'), eq(draws.machineId, MACHINE_ID)));
  if (pending.length > 0) {
    console.error(`REFUSING: ${pending.length} draw(s) are pending. Let them settle or refund first.`);
    await closeDb();
    process.exit(1);
  }

  const desk = signer('DESK_SECRET_KEY');
  const sig = await sendMemo(desk, `artefracts:commit:${MACHINE_ID}:${commitment}:${length}`);

  await db.transaction(async (tx) => {
    await tx.update(seedChains).set({ active: false }).where(eq(seedChains.machineId, MACHINE_ID));
    await tx.insert(seedChains).values({
      chainId,
      machineId: MACHINE_ID,
      commitment,
      rootCommitment: commitment,
      startIndex: length,
      cursor: length,
      committedSig: sig,
      provider: providerName(),
      active: true,
    });
    await tx
      .update(machines)
      .set({ seedCommitment: commitment, seedCursor: length })
      .where(eq(machines.machineId, MACHINE_ID));
  });

  console.log(`\n  published     ${sig}`);
  console.log(`  commitment    ${commitment}`);
  console.log(`  chain id      ${chainId}`);
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb().catch(() => {});
  process.exit(1);
});
