/**
 * The most important element on the cabinet page.
 *
 * It must be completely legible: one row per class, decimal-aligned mono
 * numbers, the probability to four decimal places, and the "1 in N" label.
 * Crown in brass, Rarity in cream.
 *
 * The expected value sits above it rather than hidden below, because conceding
 * the house edge on day one is what made every later honesty claim believable.
 */

import type { TierPool } from '../lib/api';

const NAMES = ['', 'COMMON', 'RARITY', 'CROWN', ''];

export function OddsTable({
  oddsPpm,
  pools,
  ev,
  price,
  version,
}: {
  oddsPpm: number[];
  pools: TierPool[];
  ev: string;
  price: string;
  version: number;
}) {
  const rows = oddsPpm
    .map((ppm, tier) => ({ tier, ppm }))
    .filter((r) => r.ppm > 0)
    .map((r) => ({
      ...r,
      name: NAMES[r.tier],
      pct: (r.ppm / 10_000).toFixed(4),
      // "1 in N" is the useful shape for a rare class and nonsense for a
      // common one — at 97.84% it rounds to "1 in 1", which reads as a
      // guarantee. Above a coin flip, the percentage already says it.
      oneIn: r.ppm < 500_000 ? Math.round(1_000_000 / r.ppm) : null,
      depth: pools.find((p) => p.tier === r.tier)?.depth ?? 0,
      works: pools.find((p) => p.tier === r.tier)?.works ?? 0,
    }));

  const sum = oddsPpm.reduce((a, b) => a + b, 0);

  return (
    <div>
      <p className="mono" style={{ fontSize: 'var(--t-14)', marginTop: 0 }}>
        Expected value: <span className="brass">{ev}</span>
      </p>

      <table>
        <thead>
          <tr>
            <th>Class</th>
            <th className="num">Probability</th>
            <th className="num">Odds</th>
            <th className="num">Works</th>
            <th className="num">Depth</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr
              key={r.tier}
              className={r.name === 'CROWN' ? 'tier-crown' : r.name === 'RARITY' ? 'tier-rarity' : ''}
            >
              <td style={{ letterSpacing: '0.08em', fontSize: 'var(--t-12)' }}>{r.name}</td>
              <td className="num">{r.pct}%</td>
              <td className="num dim">{r.oneIn ? `1 in ${r.oneIn.toLocaleString()}` : '—'}</td>
              <td className="num">{r.works}</td>
              <td className="num">{r.depth}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="risk" style={{ marginTop: 'var(--s-3)' }}>
        Odds version <span className="mono">{version}</span>. Fixed on-chain and summing to exactly{' '}
        <span className="mono">{sum.toLocaleString()}</span> parts per million — the program rejects
        any other configuration. Changing them requires a new machine configuration and is visible
        here. Depth is the number of shares the class can still pay out; a class that empties stops
        the draw and refunds rather than quietly paying out something lesser.
      </p>
      <p className="risk">
        Box price <span className="mono">${price}</span>. The desk bids 80% of mark for any
        unclaimed certificate, at any time.
      </p>
    </div>
  );
}
