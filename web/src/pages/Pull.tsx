import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import { Fracture } from '../components/Fracture';
import { WallLabel } from '../components/WallLabel';
import { useVerify } from '../lib/api';

const SETTLE_DEADLINE = 600; // seconds

export default function Pull() {
  const { drawId } = useParams<{ drawId: string }>();
  const verify = useVerify(drawId);

  const [age, setAge] = useState(0);

  const status = verify.data?.status;
  const settled = status === 'settled';
  const openedAt = verify.data?.openedAt;

  useEffect(() => {
    if (settled || !openedAt) return;
    const started = new Date(openedAt).getTime();
    const tick = () => setAge(Math.floor((Date.now() - started) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [settled, openedAt]);

  const result = verify.data?.result;
  // A work with no image yet gets an empty slab — never another work's picture.
  const image = `${import.meta.env.VITE_ASSET_BASE ?? ''}${result?.slabUrl ?? '/slabs/_blank.webp'}`;

  // ---------------------------------------------------------------- refunded

  if (status === 'refunded') {
    return (
      <div className="wrap narrow" style={{ padding: 'var(--s-7) var(--gutter)', textAlign: 'center' }}>
        <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
          Refunded
        </h1>
        <p className="light dim">
          This box could not be drawn, so your payment was sent back to your wallet. That is our
          failure, not yours.
        </p>
        {verify.data?.refundSig && <p className="seal">Refund: {verify.data.refundSig}</p>}
        <p style={{ marginTop: 'var(--s-5)' }}>
          <Link to="/cabinet">Back to the cabinet</Link>
        </p>
      </div>
    );
  }

  // ------------------------------------------- could not be drawn / overdue

  if (status === 'failed' || (!settled && age >= SETTLE_DEADLINE)) {
    return (
      <div className="wrap narrow" style={{ padding: 'var(--s-7) var(--gutter)' }}>
        <div className="panel panel-alarm">
          <h1 className="subhead" style={{ color: 'var(--lot)' }}>
            This draw did not settle
          </h1>
          <p>
            We could not draw this box, so your payment is being sent back to the wallet that paid.
            You do not need to do anything. This page will show the refund transaction when it
            lands.
          </p>
          <p className="risk mono">
            Draw {drawId}
            {verify.data?.paySig ? ` · payment ${verify.data.paySig.slice(0, 16)}…` : ''}
          </p>
          <p className="risk">
            If nothing has arrived after a few more minutes, contact us with the draw number above.
            Your payment and its memo are on-chain, so there is a public record of it either way.
          </p>
        </div>
      </div>
    );
  }

  // ------------------------------------------------------------ the sequence

  return (
    <div style={{ minHeight: '100vh', display: 'grid', gridTemplateRows: 'auto 1fr auto' }}>
      <div className="wrap" style={{ paddingTop: 'var(--s-4)' }}>
        <Link to="/vault" className="bare dim mono" style={{ fontSize: 'var(--t-12)' }}>
          ← Vault
        </Link>
      </div>

      {!settled ? (
        <div className="vitrine">
          <div style={{ textAlign: 'center' }}>
            <p className="eyebrow">Breaking the seal</p>
            <p className="mono dim" style={{ fontSize: 'var(--t-12)', marginTop: 'var(--s-3)' }}>
              draw {drawId} · {age}s
            </p>
            <p className="dim" style={{ maxWidth: 380, margin: 'var(--s-4) auto 0', fontSize: 'var(--t-14)' }}>
              The seed is still secret. Once it is revealed it must hash to the commitment that was
              published before you opened this box, and you can check that yourself.
            </p>
          </div>
        </div>
      ) : (
        <Fracture imageUrl={image} drawId={Number(drawId)} settled>
          <div style={{ display: 'grid', gap: 'var(--s-4)' }}>
            <WallLabel
              title={result?.title ?? 'Untitled'}
              medium="Fresco on panel, tokenised"
              dimensions={`One share of ${result?.serial ? `№${result.serial}` : 'the edition'}`}
              lotNumber={result?.workId ?? ''}
              tier={result?.tierName}
            />

            {/* The share count, last and quietest. */}
            <p className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
              1 share · serial {result?.serial} · {result?.tierName}
            </p>

            <div className="row" style={{ gap: 'var(--s-4)' }}>
              <Link to="/vault" className="bare">
                Keep it
              </Link>
              <Link to={`/w/${result?.workId}`} className="bare">
                See the work
              </Link>
              <Link to={`/verify/${drawId}`} className="bare brass">
                Verify this draw
              </Link>
            </div>
          </div>
        </Fracture>
      )}

      <div className="wrap" style={{ paddingBottom: 'var(--s-5)', textAlign: 'center' }}>
        <p className="risk">
          {settled
            ? 'Every input to this result is published. You can recompute it yourself on the verify page.'
            : 'If this cannot settle within ten minutes, your payment is sent back automatically.'}
        </p>
      </div>
    </div>
  );
}
