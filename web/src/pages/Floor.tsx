import { Link } from 'react-router-dom';

import { useDraws } from '../lib/api';

export default function Floor() {
  const draws = useDraws(100);

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        The floor
      </h1>
      <p className="light dim">Every settled draw, newest first. Including the dull ones.</p>

      <hr className="rule rule-brass" />

      {draws.isLoading && <p className="empty mono">Reading the feed…</p>}

      {draws.data?.length === 0 && (
        <div className="empty">
          <p className="light">No draws yet.</p>
          <p>
            The first one will appear here the moment it settles. <Link to="/cabinet">The cabinet</Link>{' '}
            is open.
          </p>
        </div>
      )}

      {draws.data && draws.data.length > 0 && (
        <table>
          <thead>
            <tr>
              <th className="num">Draw</th>
              <th>Work</th>
              <th>Class</th>
              <th className="num">№</th>
              <th className="num">Mark</th>
              <th>Holder</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {draws.data.map((d) => (
              <tr key={d.drawId} className={d.tierName === 'CROWN' ? 'tier-crown' : ''}>
                <td className="num dim">{d.drawId}</td>
                <td>
                  {d.workId ? (
                    <Link to={`/w/${d.workId}`} className="bare">
                      <span className="subhead title-italic" style={{ fontSize: 'var(--t-16)' }}>
                        {d.title}
                      </span>
                      <span className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
                        {' '}
                        {d.workId}
                      </span>
                    </Link>
                  ) : (
                    <span className="dim">—</span>
                  )}
                </td>
                <td>
                  <span className={d.tierName === 'CROWN' ? 'chip chip-crown' : 'chip'}>{d.tierName}</span>
                </td>
                <td className="num">{d.serial ?? '—'}</td>
                <td className="num">{d.mark ? `$${d.mark}` : '—'}</td>
                <td className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
                  {d.holder}
                </td>
                <td style={{ fontSize: 'var(--t-12)' }}>
                  <Link to={`/verify/${d.drawId}`} className="bare dim">
                    verify
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
