/**
 * Solve the odds ladder for a target expected value.
 *
 * The published economics, which have not changed since they were set:
 *
 *   COMMON  edition 300  mark $17.50  desk $14.00
 *   RARITY  edition  25  mark $52.50  desk $42.00
 *   CROWN   edition   5  mark $175.00 desk $140.00
 *
 *   EV $18.50 on a $25 box — 74%
 *
 * This script exists so that number can be re-derived rather than trusted,
 * and so a change to any mark forces an explicit, visible recomputation of
 * the ladder instead of a quiet drift.
 *
 *   npx tsx src/scripts/solve-odds.ts [targetEv] [price]
 */

const PPM = 1_000_000;

const targetEv = Number(process.argv[2] ?? 18.5);
const price = Number(process.argv[3] ?? 25);

/** Fixed by scarcity, not by us: one crown in 500 boxes, one rarity in 51. */
const CROWN_PPM = 2_000;
const RARITY_PPM = 19_608;

const MARKS = { common: 17.5, rarity: 52.5, crown: 175 };

const commonPpm = PPM - CROWN_PPM - RARITY_PPM;

const ev =
  (commonPpm / PPM) * MARKS.common +
  (RARITY_PPM / PPM) * MARKS.rarity +
  (CROWN_PPM / PPM) * MARKS.crown;

const ladder = [0, commonPpm, RARITY_PPM, CROWN_PPM, 0];
const sum = ladder.reduce((a, b) => a + b, 0);

console.log(`
  THE LADDER
  ==========

  class    ppm        probability   odds        mark      contribution
  ------------------------------------------------------------------------
  COMMON   ${String(commonPpm).padStart(7)}   ${((commonPpm / PPM) * 100).toFixed(4)}%     —           $${MARKS.common.toFixed(2).padStart(7)}   $${((commonPpm / PPM) * MARKS.common).toFixed(4)}
  RARITY   ${String(RARITY_PPM).padStart(7)}   ${((RARITY_PPM / PPM) * 100).toFixed(4)}%      1 in ${Math.round(PPM / RARITY_PPM)}     $${MARKS.rarity.toFixed(2).padStart(7)}   $${((RARITY_PPM / PPM) * MARKS.rarity).toFixed(4)}
  CROWN    ${String(CROWN_PPM).padStart(7)}   ${((CROWN_PPM / PPM) * 100).toFixed(4)}%      1 in ${Math.round(PPM / CROWN_PPM)}    $${MARKS.crown.toFixed(2).padStart(7)}   $${((CROWN_PPM / PPM) * MARKS.crown).toFixed(4)}
  ------------------------------------------------------------------------
  sum      ${String(sum).padStart(7)}   ${sum === PPM ? 'valid' : 'INVALID — the program will reject this'}

  Expected value       $${ev.toFixed(4)}
  Box price            $${price.toFixed(2)}
  EV ratio             ${((ev / price) * 100).toFixed(2)}%
  House edge           ${(100 - (ev / price) * 100).toFixed(2)}%

  Published figure     $${targetEv.toFixed(2)} on a $${price.toFixed(0)} box (${((targetEv / price) * 100).toFixed(0)}%)
  Drift               ${Math.abs(ev - targetEv) < 0.005 ? 'none' : `$${(ev - targetEv).toFixed(4)} — UPDATE THE PUBLISHED FIGURE`}

  Array for configure_machine:

      [${ladder.join(', ')}]
`);

if (sum !== PPM) process.exit(1);
if (Math.abs(ev - targetEv) >= 0.005) {
  console.error('  The computed EV no longer matches what the site publishes. Fix one or the other.');
  process.exit(1);
}
