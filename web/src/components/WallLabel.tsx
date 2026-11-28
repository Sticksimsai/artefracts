/**
 * The museum wall label — the atomic unit of the whole interface.
 *
 * Artist in Jost 500 uppercase with wide tracking, title in Cormorant italic
 * beneath, then year / medium / dimensions at 12px separated by middots, and
 * the lot number top-right in mono, prefixed `№`, in lot red. One brass
 * hairline above. Left-aligned, 280px.
 */

export interface WallLabelProps {
  artist?: string;
  title: string;
  year?: string | number;
  medium?: string;
  dimensions?: string;
  lotNumber?: string | number;
  tier?: string | null;
  grade?: string | null;
}

export function WallLabel({
  artist = 'Artefracts Studio',
  title,
  year,
  medium,
  dimensions,
  lotNumber,
  tier,
  grade,
}: WallLabelProps) {
  const meta = [year, medium, dimensions].filter(Boolean).join(' · ');

  return (
    <figcaption className="wall-label">
      {lotNumber !== undefined && <span className="lot-no">№{lotNumber}</span>}
      <div className="artist">{artist}</div>
      <div className="title">{title}</div>
      {meta && <div className="meta">{meta}</div>}
      {(tier || grade) && (
        <div className="meta" style={{ marginTop: 'var(--s-1)' }}>
          <span className={tier === 'CROWN' ? 'chip chip-crown' : 'chip'}>{grade ?? tier}</span>
        </div>
      )}
    </figcaption>
  );
}
