import type { ReactNode } from 'react';
import styles from './ErrorLayout.module.css';

export interface ErrorLayoutProps {
  /** The one sentence under the heading. */
  text: ReactNode;
  /** More about it, between the sentence and the ways out. */
  children?: ReactNode;
  /** The ways out, the main one first. */
  actions?: ReactNode;
  /** A small detail under the ways out. */
  detail?: ReactNode;
}

/**
 * The content of a page that says something is wrong, under the page's h1 (#667, #756): the same order and look in the
 * shell and in the remotes. `data-error-view` marks it: the shell's "Rozumím" then goes to the heading.
 */
export function ErrorLayout({ text, children, actions, detail }: ErrorLayoutProps) {
  return (
    <div className={styles.view} data-error-view="">
      <p className={styles.text}>{text}</p>
      {children}
      {actions ? <div className={styles.actions}>{actions}</div> : null}
      {detail}
    </div>
  );
}
