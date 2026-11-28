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
 *   desk SOL        — every send once failed for want of a fraction of a cent
 *   desk float      — drained from $476 to $2.66 while its top-up crashed
 *   seed runway     — an exhausted chain stops the machine dead
 *   inventory       — an empty class turns sales into refunds
 *   odds integrity  — the published ladder must still sum to a million
 *
 * Exits non-zero when anything is wrong, so the cron run goes red.
 */

import { PublicKey } from '@solana/web3.js';
import { and, eq, sql as raw } from 'drizzle-orm';

import { connection, MACHINE_ID, usdcBalanceOf } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { draws, machines, poolEntries } from '../db/schema.js';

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
      `${refundable.length} draw(s) pending past the ten-minute deadline: ${refundable
        .map((d) => d.drawId)
        .join(', ')}. They should have settled or been refunded by now. The settler is not working.`,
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

async function checkDesk(): Promise<void> {
  const key = process.env.DESK_PUBKEY;
  if (!key) {
    report('warn', 'desk wallet', 'DESK_PUBKEY is unset, so the desk wallet is unchecked');
    return;
  }
  const owner = new PublicKey(key);

  const sol = (await connection().getBalance(owner)) / 1e9;
  if (sol < 0.02) report('alarm', 'desk SOL', `${sol.toFixed(4)} SOL — refunds and buybacks will fail. Top up now.`);
  else if (sol < 0.1) report('warn', 'desk SOL', `${sol.toFixed(4)} SOL — top up soon.`);
  else ok.push(`desk SOL: ${sol.toFixed(3)}`);

  const usdc = Number(await usdcBalanceOf(owner)) / 1e6;
  if (usdc < 100) {
    report(
      'alarm',
      'desk float',
      `$${usdc.toFixed(2)} remaining. The standing bid and every refund are paid from here.`,
    );
  } else if (usdc < 500) report('warn', 'desk float', `$${usdc.toFixed(2)} remaining — top up soon.`);
  else ok.push(`desk float: $${usdc.toFixed(2)}`);
}

async function checkMachine(): Promise<void> {
  const [machine] = await db.select().from(machines).where(eq(machines.machineId, MACHINE_ID));
  if (!machine) {
    report('alarm', 'machine', `machine ${MACHINE_ID} does not exist`);
    return;
  }

  const sum = machine.oddsPpm.reduce((a, b) => a + b, 0);
  if (sum !== 1_000_000) report('alarm', 'odds integrity', `the ladder sums to ${sum}, not 1,000,000`);
  else ok.push('odds integrity: sums to exactly 1,000,000 ppm');

  const runway = machine.seedCursor ?? 0;
  if (runway < 100) report('alarm', 'seed runway', `${runway} seals left. At zero the machine stops.`);
  else if (runway < 2_000) report('warn', 'seed runway', `${runway} seals left — commit a new chain.`);
  else ok.push(`seed runway: ${runway.toLocaleString()} seals`);

  for (const tier of [1, 2, 3]) {
    const [d] = await db
      .select({ depth: raw<number>`coalesce(sum(${poolEntries.remaining}), 0)::int` })
      .from(poolEntries)
      .where(and(eq(poolEntries.machineId, MACHINE_ID), eq(poolEntries.tier, tier)));
    if ((d?.depth ?? 0) === 0) report('alarm', 'inventory', `class ${tier} is empty — draws that roll it are refunded`);
  }

  if (!machine.active) report('warn', 'machine', 'the machine is inactive — payments are refunded');
}

async function main(): Promise<void> {
  await Promise.allSettled([checkStuckDraws(), checkDesk(), checkMachine()]);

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
