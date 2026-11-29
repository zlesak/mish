import { cx } from '../../internal/cx';
import hidden from '../../internal/a11y.module.css';
import styles from './Progress.module.css';

/** Steps announced to screen readers: 0, 10, 20 … 100 % (#44: not every percent, that would drown the reader). */
export const ANNOUNCE_STEP = 10;

/** The last step reached by a percentage: 0–9 → 0, 10–19 → 10, …, 100 → 100. */
export const announcedStep = (percent: number) =>
  Math.min(100, Math.max(0, Math.floor(percent / ANNOUNCE_STEP) * ANNOUNCE_STEP));

export interface ProgressProps {
  /** Accessible name of the bar, e.g. "Nahrávání femur_upony.jpg". */
  label: string;
  /** 0–100. */
  value: number;
  /** Text read for a step, e.g. (p) => `femur_upony.jpg: nahráno ${p} %` (from the text catalogue, ICU). */
  announcement: (percent: number) => string;
  /** Text of the value for the progressbar role, e.g. "62 %". Default: the announcement of the current percent. */
  valueText?: (percent: number) => string;
  /** Show the label above the bar (default: only the bar, the label is the accessible name). */
  showLabel?: boolean;
  className?: string;
}

/**
 * Determinate progress (upload, import): `role=progressbar` with the exact value, plus a polite live region whose
 * text changes only when a new 10 % step is reached, so a reader hears 0, 10, 20 … 100 %, not 1, 2, 3.
 * The live region is rendered from the start (a region inserted together with its text is not announced).
 */
export function Progress({ label, value, announcement, valueText, showLabel = false, className }: ProgressProps) {
  const percent = Math.min(100, Math.max(0, Math.round(value)));
  return (
    <div className={cx(styles.progress, className)}>
      {showLabel ? (
        <span className={styles.label} aria-hidden="true">
          {label}
        </span>
      ) : null}
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={(valueText ?? announcement)(percent)}
        className={styles.track}
      >
        <div className={styles.fill} style={{ inlineSize: `${percent}%` }} />
      </div>
      <span role="status" aria-live="polite" aria-atomic="true" className={hidden.visuallyHidden}>
        {announcement(announcedStep(percent))}
      </span>
    </div>
  );
}
