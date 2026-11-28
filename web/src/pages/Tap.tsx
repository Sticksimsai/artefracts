import { Link, useParams } from 'react-router-dom';

import { useTap } from '../lib/api';

/**
 * Where the chip in a physical card lands.
 *
 * Someone has just tapped a phone against a card, so this page has one job:
 * say immediately whether the card is what it claims to be. No navigation
 * chrome competing for attention, no marketing.
 */
export default function Tap() {
  const { workId, serial } = useParams<{ workId: string; serial: string }>();
  const tap = useTap(workId, serial);
  const t = tap.data;

  return (
    <div className="wrap narrow" style={{ padding: 'var(--s-7) var(--gutter)', textAlign: 'center' }}>
      {tap.isLoading && <p className="empty mono">Checking the chip…</p>}

      {tap.isError && (
        <div className="panel panel-alarm" style={{ textAlign: 'left' }}>
          <h1 className="subhead lot">No record for this chip</h1>
          <p>
            This card does not resolve to a certificate we issued. That could mean the chip was
            re-encoded, or that the card is not ours. Either way, do not treat it as authentic.
          </p>
          <p className="mono risk">
            {workId} · serial {serial}
          </p>
        </div>
      )}

      {t && (
        <>
          <p className="eyebrow">Authentic</p>
          <h1 className="subhead title-italic" style={{ fontSize: 'var(--t-28)' }}>
            {t.title}
          </h1>
          <p className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
            {t.workId} · {t.serial} of {t.editionCap}
          </p>

          <div className="panel" style={{ marginTop: 'var(--s-5)', textAlign: 'left' }}>
            <table>
              <tbody>
                <tr>
                  <td className="dim">Certificate</td>
                  <td className="num">{t.certId}</td>
                </tr>
                <tr>
                  <td className="dim">Holder</td>
                  <td className="num mono" style={{ fontSize: 'var(--t-12)' }}>
                    {t.owner}
                  </td>
                </tr>
                <tr>
                  <td className="dim">Locked to this card</td>
                  <td className="num">{t.redeemed ? 'yes' : 'no'}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <p style={{ marginTop: 'var(--s-4)' }}>
            <Link to={`/c/${t.certId}`}>See the full record</Link>
          </p>

          <p className="risk" style={{ marginTop: 'var(--s-4)' }}>
            The chip points at an on-chain record, so the card and the certificate check each
            other. Once a certificate is claimed it can never be transferred again — the record and
            the object cannot separate.
          </p>
        </>
      )}
    </div>
  );
}
