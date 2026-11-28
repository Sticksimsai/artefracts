/**
 * Configure a machine, create its escrow token account, or switch it on.
 *
 *   npx tsx src/scripts/configure-machine.ts --machine 1 --price 25
 *   npx tsx src/scripts/create-escrow.ts --machine 1
 *   npx tsx src/scripts/set-active.ts --machine 1 --active true
 *
 * The last three are the same file under different names; see the bottom.
 *
 * The ladder is not a parameter. It is the published Season I ladder, and it
 * lives in one place so that changing it means editing code and re-running
 * `solve:odds`, rather than typing a number into a terminal at midnight.
 */

import {
  createAssociatedTokenAccountInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token';
import { basename } from 'node:path';

import { decodeMachine, toBase, usd } from '../chain/accounts.js';
import {
  connection,
  escrowUsdcFor,
  fetchAccount,
  instructions,
  pdas,
  send,
  signer,
  USDC_MINT,
} from '../chain/solana.js';

/** Season I. Index 0 and 4 are unused; the shape matches the published array. */
const ODDS_PPM = [0, 978_392, 19_608, 2_000, 0];
const FLOOR_USD = [0, 17.5, 52.5, 175, 0];
const CAP_USD = [0, 17.5, 52.5, 175, 0];

function arg(name: string, fallback?: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1 || !process.argv[i + 1]) {
    if (fallback !== undefined) return fallback;
    console.error(`missing --${name}`);
    process.exit(1);
  }
  return process.argv[i + 1];
}

async function configure(machineId: number): Promise<void> {
  const sum = ODDS_PPM.reduce((a, b) => a + b, 0);
  if (sum !== 1_000_000) {
    console.error(`the ladder sums to ${sum}, not 1,000,000. The program would reject it.`);
    process.exit(1);
  }

  const operator = signer('ADMIN_SECRET_KEY');
  const price = toBase(Number(arg('price', '25')));

  const sig = await send(
    [
      instructions.configureMachine({
        operator: operator.publicKey,
        machineId,
        price,
        oddsPpm: ODDS_PPM,
        floorUsdc: FLOOR_USD.map(toBase),
        capUsdc: CAP_USD.map(toBase),
      }),
    ],
    [operator],
  );

  const [machinePda] = pdas.machine(machineId);
  const m = await fetchAccount(machinePda, decodeMachine);
  if (!m) {
    console.error('configure landed but the machine cannot be read. Stop and investigate.');
    process.exit(1);
  }

  console.log(`\n  configured     ${sig}`);
  console.log(`  machine        ${machinePda.toBase58()}`);
  console.log(`  price          $${usd(m.price)}`);
  console.log(`  version        ${m.version}`);
  console.log(`  active         ${m.active}`);
  console.log(`  ladder         [${m.oddsPpm.join(', ')}]  sums to ${m.oddsPpm.reduce((a, b) => a + b, 0)}`);
  console.log('\n  The machine is configured but not active. Induct inventory, then set-active.');
}

async function createEscrow(machineId: number): Promise<void> {
  const payer = signer('ADMIN_SECRET_KEY');
  const [authority] = pdas.escrow(machineId);
  const ata = getAssociatedTokenAddressSync(USDC_MINT, authority, true);

  if (await connection().getAccountInfo(ata)) {
    console.log(`  escrow already exists: ${ata.toBase58()}`);
    return;
  }

  const sig = await send(
    [createAssociatedTokenAccountInstruction(payer.publicKey, ata, authority, USDC_MINT, TOKEN_PROGRAM_ID)],
    [payer],
  );

  console.log(`\n  created        ${sig}`);
  console.log(`  escrow         ${ata.toBase58()}`);
  console.log(`  authority      ${authority.toBase58()} (PDA)`);
  if (!ata.equals(escrowUsdcFor(machineId))) {
    console.error('  WARNING: this does not match what the client derives. Do not proceed.');
    process.exit(1);
  }
  console.log('  matches the address the settler and the frontend derive.');
}

async function setActive(machineId: number): Promise<void> {
  const active = arg('active', 'true') === 'true';
  const operator = signer('ADMIN_SECRET_KEY');

  if (active) {
    // Turning the machine on with empty pools sends every buyer straight to
    // the refund path, which is a bad first impression of a system whose
    // whole pitch is that it works.
    const { decodeTierPool } = await import('../chain/accounts.js');
    for (const tier of [1, 2, 3]) {
      const [poolPda] = pdas.pool(machineId, tier);
      const pool = await fetchAccount(poolPda, decodeTierPool);
      if (!pool || pool.depth === 0n) {
        console.error(
          `REFUSING: tier ${tier} has no depth. Every draw that rolls it would revert and the ` +
            'buyer would have to refund. Induct inventory first.',
        );
        process.exit(1);
      }
      console.log(`  tier ${tier}: depth ${pool.depth}`);
    }
  }

  const sig = await send(
    [instructions.setMachineActive({ operator: operator.publicKey, machineId, active })],
    [operator],
  );
  console.log(`\n  machine ${machineId} is now ${active ? 'ACTIVE' : 'inactive'} — ${sig}`);
}

async function main(): Promise<void> {
  const machineId = Number(arg('machine', '1'));
  const called = basename(process.argv[1] ?? '').replace(/\.(ts|js)$/, '');

  if (called === 'create-escrow') return createEscrow(machineId);
  if (called === 'set-active') return setActive(machineId);
  return configure(machineId);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
