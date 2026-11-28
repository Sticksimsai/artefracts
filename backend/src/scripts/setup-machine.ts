/**
 * Create or update the machine, and switch it on or off.
 *
 *   npm run setup:machine -- [--price 25] [--name "..."]
 *   npm run setup:machine -- --active true
 *
 * The ladder is not a parameter. It is the published Season I ladder and it
 * lives here, so changing it means editing code and re-running `solve:odds`
 * rather than typing a number into a terminal at midnight. Every change bumps
 * `version`, which the cabinet displays.
 */

import { eq, sql as raw } from 'drizzle-orm';

import { MACHINE_ID } from '../chain/solana.js';
import { closeDb, db } from '../db/client.js';
import { machines, poolEntries } from '../db/schema.js';
import { toBase, usd } from '../services/money.js';

/** Season I. Index 0 and 4 are unused; the shape matches the published array. */
const ODDS_PPM = [0, 978_392, 19_608, 2_000, 0];

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function main(): Promise<void> {
  const sum = ODDS_PPM.reduce((a, b) => a + b, 0);
  if (sum !== 1_000_000) throw new Error(`the ladder sums to ${sum}, not 1,000,000`);

  const active = arg('active');
  const [existing] = await db.select().from(machines).where(eq(machines.machineId, MACHINE_ID));

  if (active !== undefined) {
    if (!existing) throw new Error('create the machine first (run without --active)');
    if (active === 'true') {
      if (!existing.seedCommitment) throw new Error('REFUSING: no seed chain is committed yet');
      // Opening with an empty class sends every buyer who rolls it to a refund.
      for (const tier of [1, 2, 3]) {
        const [d] = await db
          .select({ depth: raw<number>`coalesce(sum(${poolEntries.remaining}), 0)::int` })
          .from(poolEntries)
          .where(eq(poolEntries.tier, tier));
        if (!d || d.depth === 0) throw new Error(`REFUSING: class ${tier} has no shares. Induct first.`);
        console.log(`  class ${tier}: depth ${d.depth}`);
      }
    }
    await db.update(machines).set({ active: active === 'true' }).where(eq(machines.machineId, MACHINE_ID));
    console.log(`\n  machine ${MACHINE_ID} is now ${active === 'true' ? 'ACTIVE' : 'inactive'}`);
    return;
  }

  const price = toBase(Number(arg('price') ?? 25));
  const name = arg('name') ?? existing?.name ?? 'Season I — The Fractured Fresco';

  if (existing) {
    await db
      .update(machines)
      .set({ name, priceBase: price, oddsPpm: ODDS_PPM, version: existing.version + 1 })
      .where(eq(machines.machineId, MACHINE_ID));
  } else {
    await db.insert(machines).values({ machineId: MACHINE_ID, name, priceBase: price, oddsPpm: ODDS_PPM, active: false });
  }
  console.log(`  machine ${MACHINE_ID} · ${name} · $${usd(price)} · ladder [${ODDS_PPM.join(', ')}]`);
  console.log('  inactive until you run with --active true');
}

main()
  .then(() => closeDb())
  .catch(async (e) => {
    console.error(`  ${(e as Error).message}`);
    await closeDb().catch(() => {});
    process.exit(1);
  });
