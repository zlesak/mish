import type { ReactNode } from 'react';
import { VisuallyHidden } from 'react-aria-components';
import styles from './Skeleton.module.css';

export interface SkeletonProps {
  /** Announced loading text, e.g. "Načítání modelů" (visually hidden, role="status"). */
  label: string;
  /** Number of placeholder rows. */
  rows?: number;
  /** `row` = list row (title + metadata), `text` = paragraph lines. */
  variant?: 'row' | 'text';
}

/**
 * Loading placeholder for listings (#66). The container is `aria-busy` and the shapes are hidden from assistive
 * technology; only the label is announced. The pulse stops under prefers-reduced-motion.
 */
export function Skeleton({ label, rows = 3, variant = 'row' }: SkeletonProps) {
  const shapes: ReactNode[] = Array.from({ length: rows }, (_, i) =>
    variant === 'row' ? (
      <div key={i} className={styles.row}>
        <span className={styles.title} />
        <span className={styles.meta} />
      </div>
    ) : (
      <span key={i} className={styles.line} />
    ),
  );
  return (
    <div aria-busy="true" className={styles.skeleton}>
      <VisuallyHidden role="status">{label}</VisuallyHidden>
      <div aria-hidden="true" className={styles.shapes}>
        {shapes}
      </div>
    </div>
  );
}
