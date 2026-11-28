/**
 * The watchdog.
 *
 * Three services drained or stalled silently on launch day. A heartbeat that
 * makes silence mean *dead* is worth more than any amount of error handling,
 * and this is the other half of that: something outside the process, on a
 * schedule, asking the questions a stalled process cannot ask about itself.
 *
 * Checks, each one here because of a specific failure:
 *
 *   stuck draws     — the settler stalled twice; five customers waited
 *   fee balance     — every settle failed for want of a fraction of a cent
 *   desk float      — drained from $476 to $2.66 while its top-up crashed
 *   seed runway     — an exhausted chain stops the machine dead
 *   odds integrity  — the published ladder must still sum to a million
 *
 * Exits non-zero when anything is wrong, so the cron run goes red.
 */

import { PublicKey } from '@solana/web3.js';
import { and, eq } from 'drizzle-orm';

import { decodeMachine } from '../chain/accounts.js';
import { connection, fetchAccount, pdas } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { draws } from '../db/schema.js';

const MACHINE_ID = Number(process.env.MACHINE_ID ?? 1);
const SETTLE_DEADLINE = 600;

interface Finding {
  level: 'warn' | 'alarm';
  check: string;
  detail: string;
}

const findings: Finding[] = [];
const ok: string[] = [];

function report(level: Finding['level'], check: string, detail: string) {
  findings.push({ level, check, detail });
}

async function checkStuckDraws(): Promise<void> {
  const pending = await db
    .select()
    .from(draws)
    .where(and(eq(draws.status, 'pending'), eq(draws.machineId, MACHINE_ID)));

  const now = Date.now();
  const stale = pending.filter((d) => (now - d.openedAt.getTime()) / 1000 > 120);
  const refundable = pending.filter((d) => (now - d.openedAt.getTime()) / 1000 >= SETTLE_DEADLINE);

  if (refundable.length > 0) {
    report(
      'alarm',
      'stuck draws',
      `${refundable.length} draw(s) past the refund deadline: ${refundable
        .map((d) => d.drawId)
        .join(', ')}. These people paid and got nothing. The settler is not working.`,
    );
  } else if (stale.length > 0) {
    report(
      'warn',
      'stuck draws',
      `${stale.length} draw(s) pending for over two minutes: ${stale.map((d) => d.drawId).join(', ')}`,
    );
  } else {
    ok.push(`stuck draws: none (${pending.length} in flight)`);
  }
}

async function checkFeeBalance(): Promise<void> {
  const key = process.env.SETTLER_PUBKEY;
  if (!key) {
    report('warn', 'fee balance', 'SETTLER_PUBKEY is unset, so the fee balance is unchecked');
    return;
  }
  const lamports = await connection().getBalance(new PublicKey(key));
  const sol = lamports / 1e9;
  if (sol < 0.02) {
    report('alarm', 'fee balance', `settler holds ${sol.toFixed(4)} SOL — settles will fail. Top up now.`);
  } else if (sol < 0.1) {
    report('warn', 'fee balance', `settler holds ${sol.toFixed(4)} SOL — top up soon.`);
  } else {
    ok.push(`fee balance: ${sol.toFixed(3)} SOL`);
  }
}

async function checkDeskFloat(): Promise<void> {
  const acct = process.env.DESK_USDC_ACCOUNT;
  if (!acct) {
    report('warn', 'desk float', 'DESK_USDC_ACCOUNT is unset, so the float is unchecked');
    return;
  }
  try {
    const bal = await connection().getTokenAccountBalance(new PublicKey(acct));
    const usd = Number(bal.value.amount) / 1e6;
    if (usd < 100) {
      report(
        'alarm',
        'desk float',
        `$${usd.toFixed(2)} remaining. The standing bid is published on every certificate page; ` +
          'an unfunded desk makes it a lie.',
      );
    } else if (usd < 500) {
      report('warn', 'desk float', `$${usd.toFixed(2)} remaining — top up soon.`);
    } else {
      ok.push(`desk float: $${usd.toFixed(2)}`);
    }
  } catch (e) {
    report('alarm', 'desk float', `could not read the account: ${(e as Error).message}`);
  }
}

async function checkMachine(): Promise<void> {
  const [machinePda] = pdas.machine(MACHINE_ID);
  const machine = await fetchAccount(machinePda, decodeMachine);
  if (!machine) {
    report('alarm', 'machine', `machine ${MACHINE_ID} does not exist on-chain`);
    return;
  }

  const sum = machine.oddsPpm.reduce((a, b) => a + b, 0);
  if (sum !== 1_000_000) {
    report('alarm', 'odds integrity', `the ladder sums to ${sum}, not 1,000,000`);
  } else {
    ok.push('odds integrity: sums to exactly 1,000,000 ppm');
  }

  const runway = Number(machine.seedCursor);
  if (runway < 100) {
    report('alarm', 'seed runway', `${runway} seals left. At zero the machine stops.`);
  } else if (runway < 2_000) {
    report('warn', 'seed runway', `${runway} seals left — commit a new chain.`);
  } else {
    ok.push(`seed runway: ${runway.toLocaleString()} seals`);
  }

  if (!machine.active) {
    report('warn', 'machine', 'the machine is inactive — no boxes can be opened');
  }
}

async function main(): Promise<void> {
  await Promise.allSettled([checkStuckDraws(), checkFeeBalance(), checkDeskFloat(), checkMachine()]);

  for (const line of ok) console.log(`  ok   ${line}`);
  for (const f of findings) console.log(`  ${f.level === 'alarm' ? 'ALARM' : 'warn '} ${f.check}: ${f.detail}`);

  const alarms = findings.filter((f) => f.level === 'alarm');

  if (process.env.ALERT_WEBHOOK && findings.length > 0) {
    const text = findings.map((f) => `[${f.level.toUpperCase()}] ${f.check}: ${f.detail}`).join('\n');
    try {
      await fetch(process.env.ALERT_WEBHOOK, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: `Artefracts watchdog\n${text}` }),
      });
    } catch (e) {
      console.error('  could not post to the alert webhook:', (e as Error).message);
    }
  }

  await closeDb();

  if (alarms.length > 0) {
    console.error(`\n${alarms.length} alarm(s). Exiting non-zero so this run goes red.`);
    process.exit(1);
  }
  console.log('\nall clear');
}

main().catch(async (e) => {
  console.error('watchdog itself failed:', e);
  await closeDb().catch(() => {});
  process.exit(1);
});
