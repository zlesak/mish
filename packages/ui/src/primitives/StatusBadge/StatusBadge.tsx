import { cx } from '../../internal/cx';
import styles from './StatusBadge.module.css';

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

export interface StatusBadgeProps {
  tone?: StatusTone;
  /** The status as text (e.g. "Koncept", "Publikováno"); a badge is never colour alone (WCAG 1.4.1). */
  label: string;
}

/** Status of an entity. Text is required, so the status is never told by colour alone. */
export function StatusBadge({ tone = 'neutral', label }: StatusBadgeProps) {
  return (
    <span className={cx(styles.badge, styles[tone])}>
      <span className={styles.dot} aria-hidden="true" />
      {label}
    </span>
  );
}
