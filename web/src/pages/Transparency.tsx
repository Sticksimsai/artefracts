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

          <h2 className="subhead">What you can check, and what you are trusting</h2>
          <ul style={{ fontSize: 'var(--t-14)', lineHeight: 1.7, maxWidth: 680 }}>
            <li>
              <strong>Checkable:</strong> the seed chain's commitment was published on-chain, in a
              memo, before any box was sold. Every revealed seed hashes back to it.
            </li>
            <li>
              <strong>Checkable:</strong> your payment and the seed your browser contributed are in
              your own transaction. We cannot change either after the fact.
            </li>
            <li>
              <strong>Checkable:</strong> every draw can be recomputed from its published inputs on
              the verify page, without our server.
            </li>
            <li>
              <strong>Checkable:</strong> the desk wallet is public. You can read its balance before
              you rely on the bid.
            </li>
            <li>
              <strong>Trusted:</strong> certificates, ownership and the remaining inventory are
              recorded by us, not by a smart contract. Refunds and buybacks are sent by us. If a
              draw cannot settle within ten minutes the refund is automatic, but it is our system
              that sends it.
            </li>
          </ul>
        </>
      )}

      {t.isLoading && <p className="empty mono">Reading the numbers…</p>}
    </div>
  );
}
