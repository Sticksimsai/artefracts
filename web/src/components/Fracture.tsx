/**
 * The fracture.
 * =============
 *
 * The signature moment of the product, and it depicts what the product does: a
 * whole work breaks, and you hold one facet that still shows the whole.
 *
 * The order matters enormously. The artist and title are legible on the whole
 * work *before* it fractures, so you learn **what** you pulled before you learn
 * **how much** of it. The share count is revealed last, in mono, as the
 * quietest element on screen. Pulling "a Basquiat" and then discovering it is
 * one three-hundredth of one is a far better sequence than leading with the
 * fraction.
 *
 * Nothing bounces. Nothing scales past 1.0. No confetti, no particles, no glow.
 * The restraint is the effect.
 *
 * Shards radiate from a single origin, the way glass actually breaks, with
 * irregular angular spacing and two concentric crack rings — never a grid, never
 * equal sizes. The geometry is seeded from the draw id, so a given draw always
 * fractures the same way and a screenshot is reproducible.
 *
 * `prefers-reduced-motion` cuts the whole sequence to a crossfade from the
 * whole work to the single lit facet.
 */

import { useEffect, useMemo, useRef, useState } from 'react';

type Phase = 'whole' | 'cracking' | 'separated' | 'labelled';

const W = 1000;
const H = 1000;

/** Deterministic PRNG so a draw always fractures identically. */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0xffffffff;
  };
}

interface Shard {
  points: string;
  outer: boolean;
}

/** Radial shards from an impact point, split by two irregular crack rings. */
function buildShards(seed: number): { shards: Shard[]; origin: [number, number]; cracks: string[] } {
  const r = rng(seed);
  const ox = W * (0.3 + r() * 0.4);
  const oy = H * (0.3 + r() * 0.4);

  // Irregular angular spacing: 6–8 rays, each nudged off a regular division.
  // Fewer rays than a real impact produces, deliberately — a dozen wedges
  // leaves every piece too narrow to carry any of the painting.
  const rays = 6 + Math.floor(r() * 3);
  const angles: number[] = [];
  for (let i = 0; i < rays; i++) {
    const base = (i / rays) * Math.PI * 2;
    angles.push(base + (r() - 0.5) * ((Math.PI * 2) / rays) * 0.75);
  }
  angles.sort((a, b) => a - b);

  // Where each ray meets the edge of the plane.
  const edge = (a: number): [number, number] => {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const tx = dx > 0 ? (W - ox) / dx : dx < 0 ? -ox / dx : Infinity;
    const ty = dy > 0 ? (H - oy) / dy : dy < 0 ? -oy / dy : Infinity;
    const t = Math.min(tx, ty);
    return [ox + dx * t, oy + dy * t];
  };

  const shards: Shard[] = [];
  const cracks: string[] = [];

  for (let i = 0; i < angles.length; i++) {
    const a1 = angles[i];
    const a2 = angles[(i + 1) % angles.length];
    const e1 = edge(a1);
    const e2 = edge(a2);

    // The crack ring: an irregular fraction of the way out along each ray.
    const f1 = 0.3 + r() * 0.3;
    const f2 = 0.3 + r() * 0.3;
    const m1: [number, number] = [ox + (e1[0] - ox) * f1, oy + (e1[1] - oy) * f1];
    const m2: [number, number] = [ox + (e2[0] - ox) * f2, oy + (e2[1] - oy) * f2];

    // Inner shard: origin to the crack ring.
    shards.push({
      points: `${ox},${oy} ${m1[0]},${m1[1]} ${m2[0]},${m2[1]}`,
      outer: false,
    });

    // Outer shard: crack ring to the edge, following the border around corners
    // so the shards tile the plane without gaps.
    const corners = cornersBetween(e1, e2);
    shards.push({
      points: [
        `${m1[0]},${m1[1]}`,
        `${e1[0]},${e1[1]}`,
        ...corners.map((c) => `${c[0]},${c[1]}`),
        `${e2[0]},${e2[1]}`,
        `${m2[0]},${m2[1]}`,
      ].join(' '),
      outer: true,
    });

    cracks.push(`M ${ox} ${oy} L ${m1[0]} ${m1[1]} L ${e1[0]} ${e1[1]}`);
    cracks.push(`M ${m1[0]} ${m1[1]} L ${m2[0]} ${m2[1]}`);
  }

  return { shards, origin: [ox, oy], cracks };
}

/** Which plane corners lie between two edge points, walking clockwise. */
function cornersBetween(a: [number, number], b: [number, number]): [number, number][] {
  const CORNERS: [number, number][] = [
    [W, 0],
    [W, H],
    [0, H],
    [0, 0],
  ];
  const side = (p: [number, number]): number => {
    if (Math.abs(p[1]) < 0.5) return 0; // top
    if (Math.abs(p[0] - W) < 0.5) return 1; // right
    if (Math.abs(p[1] - H) < 0.5) return 2; // bottom
    return 3; // left
  };
  const from = side(a);
  const to = side(b);
  const out: [number, number][] = [];
  let s = from;
  let guard = 0;
  while (s !== to && guard++ < 4) {
    out.push(CORNERS[s]);
    s = (s + 1) % 4;
  }
  return out;
}

const reduced = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

export function Fracture({
  imageUrl,
  drawId,
  settled,
  children,
}: {
  imageUrl: string;
  drawId: number;
  /** The fracture waits for settlement. Until then the whole work is held. */
  settled: boolean;
  /** The wall label, slid up from beneath once the facets have separated. */
  children?: React.ReactNode;
}) {
  const [phase, setPhase] = useState<Phase>('whole');
  const timers = useRef<number[]>([]);

  const { shards, cracks } = useMemo(() => buildShards(drawId * 2654435761), [drawId]);

  // Which facet is yours. Seeded, so it is the same facet every time this draw
  // is opened — including in a screenshot taken a year later.
  //
  // Chosen from the outer ring, and from the half of it closest to the middle
  // of the plane. Two reasons, both learned from looking at it: the inner
  // shards converge on the impact point and are too small to carry any image,
  // and a shard out at the corner is usually all margin. A lit sliver of blank
  // border reads as broken glass rather than as a share of a painting, which
  // is the opposite of the point.
  const litIndex = useMemo(() => {
    const scored = shards
      .map((s, i) => ({ i, s }))
      .filter(({ s }) => s.outer)
      .map(({ i, s }) => {
        const pts = s.points.split(' ').map((p) => p.split(',').map(Number));
        const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
        const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
        return { i, d: Math.hypot(cx - W / 2, cy - H / 2) };
      })
      .sort((a, b) => a.d - b.d);

    const pool = scored.slice(0, Math.max(1, Math.ceil(scored.length / 2)));
    const r = rng(drawId * 40503 + 7);
    r();
    return pool[Math.floor(r() * pool.length)]?.i ?? 0;
  }, [drawId, shards]);

  useEffect(() => {
    if (!settled) return;

    if (reduced()) {
      // Straight to the end: a crossfade, no propagation.
      setPhase('separated');
      timers.current.push(window.setTimeout(() => setPhase('labelled'), 200));
      return;
    }

    // A 600ms floor on the whole work so it never flashes past, even when the
    // settle lands in under a second.
    timers.current.push(window.setTimeout(() => setPhase('cracking'), 600));
    timers.current.push(window.setTimeout(() => setPhase('separated'), 1500));
    timers.current.push(window.setTimeout(() => setPhase('labelled'), 1750));

    return () => {
      timers.current.forEach(clearTimeout);
      timers.current = [];
    };
  }, [settled]);

  const separated = phase === 'separated' || phase === 'labelled';

  return (
    <div className="vitrine">
      <div style={{ position: 'relative', width: 'min(86vw, 560px)' }}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          style={{ width: '100%', height: 'auto', display: 'block', overflow: 'visible' }}
          role="img"
          aria-label={separated ? 'The work, fractured. One facet is yours.' : 'The work, whole.'}
        >
          <defs>
            {shards.map((s, i) => (
              <clipPath key={i} id={`shard-${drawId}-${i}`}>
                <polygon points={s.points} />
              </clipPath>
            ))}
          </defs>

          {/* The whole work. Present until the facets separate, so artist and
              title are read against an unbroken plane. */}
          <image
            href={imageUrl}
            x="0"
            y="0"
            width={W}
            height={H}
            preserveAspectRatio="xMidYMid slice"
            style={{
              opacity: separated ? 0 : 1,
              transition: 'opacity 320ms ease',
            }}
          />

          {/* The facets. */}
          {separated &&
            shards.map((_, i) => (
              <g
                key={i}
                className={`facet ${i === litIndex ? 'facet-lit' : 'facet-dim'}`}
                clipPath={`url(#shard-${drawId}-${i})`}
              >
                <image
                  href={imageUrl}
                  x="0"
                  y="0"
                  width={W}
                  height={H}
                  preserveAspectRatio="xMidYMid slice"
                />
              </g>
            ))}

          {/* Hairline brass cracks, propagating from the origin. */}
          {(phase === 'cracking' || separated) && (
            <g style={{ opacity: separated ? 0.35 : 1, transition: 'opacity 320ms ease' }}>
              {cracks.map((d, i) => (
                <path
                  key={i}
                  d={d}
                  className="fracture-line"
                  style={{
                    strokeDasharray: 2200,
                    strokeDashoffset: phase === 'cracking' ? 2200 : 0,
                    animation:
                      phase === 'cracking'
                        ? `crack 900ms cubic-bezier(0.22, 1, 0.36, 1) ${i * 18}ms forwards`
                        : undefined,
                  }}
                />
              ))}
            </g>
          )}
        </svg>

        {/* The label slides up from beneath, last. */}
        <div
          style={{
            marginTop: 'var(--s-4)',
            opacity: phase === 'labelled' ? 1 : 0,
            transform: phase === 'labelled' ? 'translateY(0)' : 'translateY(10px)',
            transition: 'opacity 250ms ease, transform 250ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        >
          {children}
        </div>
      </div>

      <style>{`@keyframes crack { to { stroke-dashoffset: 0; } }`}</style>
    </div>
  );
}
