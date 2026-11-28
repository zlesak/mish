import type { ReactNode } from 'react';
import { Icon } from '../../internal/Icon';
import { cx } from '../../internal/cx';
import styles from './EmptyState.module.css';

/** #66: nothing exists yet / filters match nothing / a search found nothing. */
export type EmptyStateKind = 'no-content' | 'no-match' | 'no-result';

export interface EmptyStateProps {
  kind?: EmptyStateKind;
  title: string;
  description?: string;
  /** Next step: create the first item, clear filters, … */
  action?: ReactNode;
  /** Heading level inside the page (the page h1 is the template's). */
  headingLevel?: 2 | 3;
}

/** Unified empty state (#66). */
export function EmptyState({ kind = 'no-content', title, description, action, headingLevel = 2 }: EmptyStateProps) {
  const Heading = headingLevel === 2 ? 'h2' : 'h3';
  return (
    <div className={cx(styles.empty, styles[kind])}>
      <Icon name={kind === 'no-content' ? 'empty' : 'search'} className={styles.icon} />
      <Heading className={styles.title}>{title}</Heading>
      {description ? <p className={styles.description}>{description}</p> : null}
      {action ? <div className={styles.action}>{action}</div> : null}
    </div>
  );
}
