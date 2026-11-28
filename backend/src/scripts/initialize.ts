/**
 * One-time setup: create the config account and assign the roles.
 *
 *   npx tsx src/scripts/initialize.ts --curator <pk> --settler <pk> --desk <pk> --treasury <usdc account>
 *
 * The roles are deliberately separate, and the original got this wrong three
 * times — the deploy script granted the operator role to the curator address,
 * so the deployer could not commit the seed chain, and the same class of
 * mistake then recurred for the desk and redemption roles. So this script
 * reads the config back and prints every role for you to check by eye before
 * anything else happens.
 */

import { PublicKey } from '@solana/web3.js';

import { decodeConfig } from '../chain/accounts.js';
import { fetchAccount, instructions, pdas, send, signer, USDC_MINT } from '../chain/solana.js';

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1 || !process.argv[i + 1]) {
    console.error(`missing --${name}`);
    process.exit(1);
  }
  return process.argv[i + 1];
}

async function main(): Promise<void> {
  const admin = signer('ADMIN_SECRET_KEY');
  const curator = new PublicKey(arg('curator'));
  const settler = new PublicKey(arg('settler'));
  const desk = new PublicKey(arg('desk'));
  const treasury = new PublicKey(arg('treasury'));

  const [configPda] = pdas.config();
  if (await fetchAccount(configPda, decodeConfig)) {
    console.error('config already exists. Use set-roles.ts to change roles.');
    process.exit(1);
  }

  const sig = await send(
    [instructions.initialize({ admin: admin.publicKey, curator, settler, desk, treasury })],
    [admin],
  );

  const cfg = await fetchAccount(configPda, decodeConfig);
  if (!cfg) {
    console.error('initialize landed but the config cannot be read. Stop and investigate.');
    process.exit(1);
  }

  const expected: [string, PublicKey, PublicKey][] = [
    ['admin', cfg.admin, admin.publicKey],
    ['curator', cfg.curator, curator],
    ['settler', cfg.settler, settler],
    ['desk', cfg.desk, desk],
    ['treasury', cfg.treasury, treasury],
    ['usdc mint', cfg.usdcMint, USDC_MINT],
  ];

  console.log(`\n  initialised    ${sig}`);
  console.log(`  config         ${configPda.toBase58()}\n`);

  let wrong = 0;
  for (const [name, got, want] of expected) {
    const match = got.equals(want);
    if (!match) wrong++;
    console.log(`  ${match ? 'ok  ' : 'WRONG'} ${name.padEnd(10)} ${got.toBase58()}`);
  }

  if (wrong > 0) {
    console.error(`\n  ${wrong} role(s) are not what was asked for. Fix with set-roles.ts before going further.`);
    process.exit(1);
  }
  console.log('\n  every role matches. Check them against your key list by eye anyway.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
