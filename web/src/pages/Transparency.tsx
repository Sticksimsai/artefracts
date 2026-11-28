import { useTransparency } from '../lib/api';

export default function Transparency() {
  const t = useTransparency();
  const d = t.data;

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        Transparency
      </h1>

      {d && (
        <>
          <div
            className="row"
            style={{ gap: 'var(--s-6)', marginTop: 'var(--s-5)', alignItems: 'stretch' }}
          >
            {[
              [d.pulls, 'Pulls'],
              [d.collectors, 'Collectors'],
              [d.certificates, 'Certificates'],
              [d.physicalClaims, 'Physical claims'],
            ].map(([v, label], i) => (
              <div
                key={String(label)}
                style={{
                  paddingLeft: i === 0 ? 0 : 'var(--s-6)',
                  borderLeft: i === 0 ? 'none' : '1px solid var(--rule-brass)',
                }}
              >
                <div className="counter">{Number(v).toLocaleString()}</div>
                <div className="eyebrow" style={{ marginTop: 'var(--s-2)' }}>
                  {label}
                </div>
              </div>
            ))}
          </div>

          <hr className="rule rule-brass" />

          <h2 className="subhead">Observed against published</h2>
          <p className="dim" style={{ fontSize: 'var(--t-14)', maxWidth: 620 }}>
            The number almost nobody publishes. If the machine were not doing what it says, this is
            the table where you would see it.
          </p>

          <table style={{ marginTop: 'var(--s-3)' }}>
            <thead>
              <tr>
                <th>Class</th>
                <th className="num">Published</th>
                <th className="num">Observed</th>
                <th className="num">Count</th>
              </tr>
            </thead>
            <tbody>
              {d.odds.map((o) => (
                <tr key={o.tier} className={o.name === 'CROWN' ? 'tier-crown' : ''}>
                  <td style={{ fontSize: 'var(--t-12)', letterSpacing: '0.08em' }}>{o.name}</td>
                  <td className="num">{o.publishedPct}</td>
                  <td className="num">{o.observedPct ?? '—'}</td>
                  <td className="num dim">{o.observed}</td>
                </tr>
              ))}
            </tbody>
          </table>

          <p className="risk" style={{ marginTop: 'var(--s-3)', maxWidth: 620 }}>
            {d.caveat}
          </p>

          <hr className="rule" />

          <div className="panel">
            <h3 className="eyebrow">What we do not publish</h3>
            <p style={{ fontSize: 'var(--t-14)', margin: 0 }}>{d.note}</p>
          </div>

          <hr className="rule" />

          <h2 className="subhead">What is structural rather than promised</h2>
          <ul style={{ fontSize: 'var(--t-14)', lineHeight: 1.7, maxWidth: 680 }}>
            <li>
              The odds are on-chain and must sum to exactly 1,000,000 ppm. The program rejects any
              other configuration, so the published ladder and the one in use cannot diverge.
            </li>
            <li>
              The seed chain is committed before any box is sold, and the program refuses any seed
              that does not hash to the current commitment. We cannot choose your outcome.
            </li>
            <li>
              Ten minutes after opening, you can reclaim your payment yourself. That path is signed
              by you and nobody else — it works whether or not we are awake, solvent, or willing.
            </li>
            <li>
              The desk float is a public account. You can check it before you rely on the bid.
            </li>
            <li>
              Draw records are never deleted. We pay the rent to keep every draw independently
              verifiable on-chain, forever.
            </li>
          </ul>
        </>
      )}

      {t.isLoading && <p className="empty mono">Reading the numbers…</p>}
    </div>
  );
}
