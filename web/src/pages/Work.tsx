import { Link, useParams } from 'react-router-dom';

import { WallLabel } from '../components/WallLabel';
import { useWork } from '../lib/api';

export default function Work() {
  const { workId } = useParams<{ workId: string }>();
  const work = useWork(workId);
  const w = work.data;

  if (work.isLoading) return <p className="wrap empty mono">Reading the work…</p>;
  if (!w)
    return (
      <div className="wrap narrow empty">
        <h1 className="subhead">No such work</h1>
        <p>
          Work ids look like <span className="mono">GC-022</span> or <span className="mono">S1-141</span>.
          The full list is in <Link to="/gallery">the collection</Link>.
        </p>
      </div>
    );

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <div
        className="grid"
        style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 380px)', alignItems: 'start' }}
      >
        <div>
          {(w.slabUrl || w.imageUrl) && (
            <img src={w.slabUrl ?? w.imageUrl ?? ''} alt={w.title} style={{ width: '100%', display: 'block' }} />
          )}
        </div>

        <div className="stack">
          <WallLabel
            title={w.title}
            medium="Fresco on panel, tokenised"
            dimensions={`Edition of ${w.editionCap}`}
            lotNumber={w.workId}
            tier={w.tierName}
            grade={w.grade}
          />

          <table>
            <tbody>
              <tr>
                <td className="dim">Class</td>
                <td className="num">{w.tierName}</td>
              </tr>
              <tr>
                <td className="dim">Grade</td>
                <td className="num">{w.grade ?? '—'}</td>
              </tr>
              <tr>
                <td className="dim">Edition</td>
                <td className="num">
                  {w.minted} of {w.editionCap} issued
                </td>
              </tr>
              <tr>
                <td className="dim">Mark</td>
                <td className="num">${w.mark}</td>
              </tr>
              <tr>
                <td className="dim">Desk bid</td>
                <td className="num brass">${w.deskBid}</td>
              </tr>
              <tr>
                <td className="dim">Valuation expires</td>
                <td className="num" style={{ fontSize: 'var(--t-12)' }}>
                  {new Date(w.navExpiresAt).toISOString().slice(0, 10)}
                </td>
              </tr>
              <tr>
                <td className="dim">Provenance</td>
                <td className="num" style={{ fontSize: 'var(--t-12)' }}>
                  {w.acquired ? 'Acquired' : 'Studio original'}
                </td>
              </tr>
            </tbody>
          </table>

          <p className="risk">
            A valuation that has expired cannot be committed to the machine — the program refuses
            it. That is what stops a stale mark being sold as a current one.
          </p>

          {w.edition.length > 0 && (
            <>
              <h3 className="eyebrow">The edition</h3>
              <table>
                <thead>
                  <tr>
                    <th className="num">№</th>
                    <th>Holder</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {w.edition.map((e) => (
                    <tr key={e.serial}>
                      <td className="num">{e.serial}</td>
                      <td className="mono" style={{ fontSize: 'var(--t-12)' }}>
                        {e.holder}
                      </td>
                      <td style={{ fontSize: 'var(--t-12)' }} className={e.redeemed ? 'lot' : 'dim'}>
                        {e.redeemed ? 'Claimed' : 'Held'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </div>
      </div>

      <style>{`
        @media (max-width: 860px) {
          .wrap > .grid { grid-template-columns: minmax(0, 1fr) !important; }
        }
      `}</style>
    </div>
  );
}
