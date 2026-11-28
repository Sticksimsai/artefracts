import { useState } from 'react';
import { Link } from 'react-router-dom';

import { WallLabel } from '../components/WallLabel';
import { useCollection } from '../lib/api';

const FILTERS = [
  { tier: undefined, label: 'All' },
  { tier: 1, label: 'Common' },
  { tier: 2, label: 'Rarity' },
  { tier: 3, label: 'Crown' },
];

export default function Gallery() {
  const [tier, setTier] = useState<number | undefined>(undefined);
  const collection = useCollection(tier);

  const works = collection.data ?? [];

  return (
    <div className="wrap" style={{ paddingTop: 'var(--s-6)' }}>
      <h1 className="display" style={{ fontSize: 'var(--t-44)' }}>
        The collection
      </h1>
      <p className="light dim" style={{ maxWidth: 620 }}>
        Season I — The Fractured Fresco. We started with the studio's own work on purpose: every
        mechanism was proven on art we fully controlled before anything acquired went near the
        machine.
      </p>

      {/* Plain text toggles with a brass underline on the active one. */}
      <div className="row" style={{ marginTop: 'var(--s-4)' }}>
        {FILTERS.map((f) => (
          <button
            key={f.label}
            className="quiet"
            onClick={() => setTier(f.tier)}
            style={{
              borderBottomColor: tier === f.tier ? 'var(--brass-lit)' : 'transparent',
              color: tier === f.tier ? 'var(--brass-lit)' : 'var(--cream)',
            }}
          >
            {f.label}
          </button>
        ))}
        <span className="mono dim" style={{ fontSize: 'var(--t-12)' }}>
          {works.length} works
        </span>
      </div>

      <hr className="rule rule-brass" />

      {collection.isLoading && <p className="empty mono">Reading the collection…</p>}

      {!collection.isLoading && works.length === 0 && (
        <div className="empty">
          <p className="light">Nothing inducted in this class yet.</p>
          <p>
            Works enter the machine in tranches. Try <button className="quiet" onClick={() => setTier(undefined)}>all classes</button>.
          </p>
        </div>
      )}

      <div className="hang" style={{ flexWrap: 'wrap', overflowX: 'visible', alignItems: 'flex-end' }}>
        {works.map((w) => (
          <figure key={w.artworkId} style={{ maxWidth: 280 }}>
            <Link to={`/w/${w.workId}`} className="bare">
              {w.slabUrl || w.imageUrl ? (
                <img src={w.slabUrl ?? w.imageUrl ?? ''} alt={w.title} loading="lazy" />
              ) : (
                <div
                  style={{
                    width: 220,
                    height: 300,
                    border: '1px solid var(--rule)',
                    display: 'grid',
                    placeItems: 'center',
                  }}
                  className="mono dim"
                >
                  {w.workId}
                </div>
              )}
            </Link>
            <WallLabel
              title={w.title}
              medium="Fresco on panel, tokenised"
              dimensions={`${w.minted}/${w.editionCap} issued · mark $${w.mark}`}
              lotNumber={w.workId}
              tier={w.tierName}
              grade={w.grade}
            />
          </figure>
        ))}
      </div>
    </div>
  );
}
