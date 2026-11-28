import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { WallLabel } from '../components/WallLabel';
import { useCollection, useMachine, useStats } from '../lib/api';

/** Counters animate up from zero over 1.2s. Nothing else on the page moves. */
function Counter({ value, prefix = '' }: { value: number; prefix?: string }) {
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (!value) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setShown(value);
      return;
    }
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const t = Math.min((now - start) / 1200, 1);
      // Ease out: fast then settling, never overshooting.
      setShown(Math.round(value * (1 - Math.pow(1 - t, 3))));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return (
    <span className="counter">
      {prefix}
      {shown.toLocaleString()}
    </span>
  );
}

export default function Landing() {
  const stats = useStats();
  const machine = useMachine();
  const collection = useCollection();

  const hang = (collection.data ?? []).filter((w) => w.slabUrl || w.imageUrl).slice(0, 12);

  return (
    <>
      {/* Hero */}
      <section
        style={{
          minHeight: '72vh',
          display: 'grid',
          placeItems: 'center',
          textAlign: 'center',
        }}
      >
        <div className="wrap narrow">
          <h1 className="display" style={{ fontSize: 'var(--t-72)' }}>
            A vault that fills itself.
          </h1>

          <p className="light dim" style={{ margin: 'var(--s-4) auto 0', maxWidth: 560 }}>
            Open a box for ${machine.data?.price ?? '25'}. Inside is a fragment of a real artwork —
            a share you hold, that the desk will buy back at 80% of mark whenever you want, and
            that you can claim as a physical card with a chip that proves itself.
          </p>

          <div
            className="row"
            style={{
              justifyContent: 'center',
              gap: 'var(--s-6)',
              marginTop: 'var(--s-6)',
              alignItems: 'stretch',
            }}
          >
            <div>
              <Counter value={stats.data?.works ?? 0} />
              <div className="eyebrow" style={{ marginTop: 'var(--s-2)' }}>
                Works in the vault
              </div>
            </div>
            <div style={{ borderLeft: '1px solid var(--rule-brass)' }} />
            <div>
              <Counter value={stats.data?.certificates ?? 0} />
              <div className="eyebrow" style={{ marginTop: 'var(--s-2)' }}>
                Certificates held
              </div>
            </div>
          </div>

          <div className="row" style={{ justifyContent: 'center', marginTop: 'var(--s-6)' }}>
            <Link to="/cabinet" className="btn bare primary">
              Open a box
            </Link>
            <Link to="/transparency" className="btn bare">
              See the odds
            </Link>
          </div>
        </div>
      </section>

      {/* The hang */}
      {hang.length > 0 && (
        <section style={{ background: 'var(--ink-raised)' }}>
          <div className="wrap">
            <h2 className="eyebrow">The hang</h2>
            <div className="hang">
              {hang.map((w) => (
                <figure key={w.artworkId}>
                  <Link to={`/w/${w.workId}`} className="bare">
                    <img src={w.slabUrl ?? w.imageUrl ?? ''} alt={w.title} loading="lazy" />
                  </Link>
                  <WallLabel
                    title={w.title}
                    medium="Fresco on panel, tokenised"
                    dimensions={`Edition of ${w.editionCap}`}
                    lotNumber={w.workId}
                    tier={w.tierName}
                    grade={w.grade}
                  />
                </figure>
              ))}
            </div>
            <p className="risk">
              <Link to="/gallery" className="bare brass">
                The full collection →
              </Link>
            </p>
          </div>
        </section>
      )}

      {/* How it works */}
      <section>
        <div className="wrap">
          <h2 className="eyebrow">How it works</h2>
          <div
            className="grid"
            style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', marginTop: 'var(--s-4)' }}
          >
            {[
              ['01', 'Open a box', 'Send $25 in USDC. Your browser adds a seed we cannot see in advance.'],
              ['02', 'The seal breaks', 'We reveal the next seed in a chain committed before you existed as a customer.'],
              ['03', 'You hold a facet', 'A certificate for one share of one work, with a published mark.'],
              ['04', 'Keep, sell, or claim', 'Hold it, sell it to the desk at 80%, or claim the physical card.'],
            ].map(([n, h, b], i) => (
              <div
                key={n}
                style={{
                  paddingLeft: i === 0 ? 0 : 'var(--s-4)',
                  borderLeft: i === 0 ? 'none' : '1px solid var(--rule-brass)',
                }}
              >
                <div className="mono brass" style={{ fontSize: 'var(--t-12)' }}>
                  {n}
                </div>
                <h3 className="subhead" style={{ marginTop: 'var(--s-1)' }}>
                  {h}
                </h3>
                <p className="dim" style={{ fontSize: 'var(--t-14)' }}>
                  {b}
                </p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Odds disclosure */}
      <section style={{ background: 'var(--cream)', color: 'var(--ink)' }}>
        <div className="wrap narrow" style={{ textAlign: 'center' }}>
          <h2 className="display" style={{ fontSize: 'var(--t-44)' }}>
            Published odds. Verifiable draws.
          </h2>
          <p style={{ maxWidth: 600, margin: 'var(--s-4) auto 0' }}>
            The odds are published and sum to exactly one million parts per million. The seed chain
            was committed on-chain before the first box was sold, and every draw can be recomputed
            from its published inputs by anyone. We publish the expected value too:{' '}
            <strong className="mono">{machine.data?.publishedEv.display ?? '$18.50 on a $25 box'}</strong>.
            Most boxes return less than you paid. That is what the number means, and we would rather
            you knew it before you spent anything.
          </p>
          <p style={{ marginTop: 'var(--s-4)' }}>
            <Link to="/verify" style={{ color: 'var(--lot)', borderColor: 'var(--lot)' }}>
              Verify a draw yourself
            </Link>
          </p>
        </div>
      </section>
    </>
  );
}
