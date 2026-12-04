import styles from './ModelPreview.module.css';

/**
 * A picture of what the viewer does (decorative, so hidden from assistive technology): a bone with its named regions
 * marked, and the hint that it turns. The region names are the anatomical Latin of the viewer's own areas, the same in
 * every language. Drawn from tokens only; replaced by a real loop of the viewer when the release has one (videos.ts).
 */
/** The marked regions: the viewer's own Latin names (language-neutral) and where their labels stand. */
const REGIONS = [
  { name: 'Caput femoris', x: 60, y: 46 },
  { name: 'Condyli', x: 478, y: 56 },
  { name: 'Corpus', x: 262, y: 256 },
] as const;

export function ModelPreview({ hint, bare }: { hint?: string; bare?: boolean }) {
  // `bare`: only the drawing, centred in the box of its host (the landing stage's poster when it has no picture, #295);
  // the host brings the panel, the hint and, with a live model, the labels.
  return (
    <div className={bare ? styles.bare : styles.preview} aria-hidden="true">
      <svg className={styles.art} viewBox="0 0 600 300" focusable="false">
        <path
          className={styles.bone}
          d="M70 140C58 100 100 62 138 80C162 92 154 118 178 126L420 148C452 150 470 138 500 128C540 116 578 148 562 186C550 214 506 216 482 206C456 198 440 190 410 190L186 178C164 176 150 192 132 216C102 252 60 238 62 202C64 176 92 162 70 140Z"
        />
        <ellipse className={styles.shadow} cx="300" cy="262" rx="210" ry="22" />
        <g className={styles.lines}>
          <line x1="132" y1="58" x2="112" y2="100" />
          <line x1="520" y1="68" x2="496" y2="140" />
          <line x1="300" y1="170" x2="300" y2="236" />
        </g>
        <g className={styles.dots}>
          <circle cx="112" cy="102" r="7" />
          <circle cx="496" cy="142" r="7" />
          <circle cx="300" cy="168" r="7" />
        </g>
        <g className={styles.names}>
          {REGIONS.map(({ name, x, y }) => (
            <text key={name} x={x} y={y}>
              {name}
            </text>
          ))}
        </g>
      </svg>
      {hint ? <span className={styles.hint}>{hint}</span> : null}
    </div>
  );
}
