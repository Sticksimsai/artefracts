/**
 * Publish a seed chain's commitment on-chain.
 *
 *   npx tsx src/scripts/commit-chain.ts <commitment> <length>
 *
 * Do this before the machine is ever made active, and never while draws are
 * pending: committing a new chain strands them, because the seed their draw
 * was opened against is no longer the one the program expects. Settle or
 * refund first.
 */

import { decodeMachine } from '../chain/accounts.js';
import { fetchAccount, instructions, pdas, send, signer } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { draws } from '../db/schema.js';
import { fromHex, toHex } from '../services/outcome.js';
import { and, eq } from 'drizzle-orm';

const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);

async function main(): Promise<void> {
  const [commitmentHex, lengthArg] = process.argv.slice(2);
  if (!commitmentHex || !lengthArg) {
    console.error('usage: commit-chain.ts <commitment> <length>');
    process.exit(1);
  }
  const commitment = fromHex(commitmentHex);
  const length = BigInt(lengthArg);

  const pending = await db
    .select({ drawId: draws.drawId })
    .from(draws)
    .where(and(eq(draws.status, 'pending'), eq(draws.machineId, MACHINE_ID)));

  if (pending.length > 0) {
    console.error(
      `REFUSING: ${pending.length} draw(s) are still pending (${pending
        .map((p) => p.drawId)
        .join(', ')}). Committing now would strand them — their seeds would no ` +
        'longer verify. Settle or let them refund first.',
    );
    await closeDb();
    process.exit(1);
  }

  const operator = signer('ADMIN_SECRET_KEY');
  const [machinePda] = pdas.machine(MACHINE_ID);
  const before = await fetchAccount(machinePda, decodeMachine);

  console.log(`  machine      ${MACHINE_ID}`);
  console.log(`  operator     ${operator.publicKey.toBase58()}`);
  console.log(`  current      ${before ? toHex(before.seedCommitment) : 'none'}`);
  console.log(`  new          ${toHex(commitment)}`);
  console.log(`  length       ${length}`);

  const sig = await send(
    [
      instructions.commitSeedChain({
        operator: operator.publicKey,
        machineId: MACHINE_ID,
        commitment: Buffer.from(commitment),
        length,
      }),
    ],
    [operator],
  );

  const after = await fetchAccount(machinePda, decodeMachine);
  if (!after || toHex(after.seedCommitment) !== toHex(commitment)) {
    console.error('  VERIFY FAILED: the on-chain commitment is not what we just sent.');
    await closeDb();
    process.exit(1);
  }

  console.log(`\n  committed    ${sig}`);
  console.log('  verified against on-chain state.');
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb().catch(() => {});
  process.exit(1);
});
