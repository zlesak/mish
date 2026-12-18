import { useId, useRef, type ReactNode } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from '@mish/i18n';
import { Notification, useRetryFocus, type RetryOutcome } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import actions from '../layout/actions.module.css';
import styles from './Dashboard.module.css';

/** What one block shows: its data are on the way, one of them failed (R55: that block only), or it can be drawn. */
export type BlockState<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly retry: () => Promise<RetryOutcome> }
  | { readonly status: 'ready'; readonly data: T };

/**
 * The state of a block from the queries it needs. One failed query fails the block (a block that cannot subtract what
 * the student has done would show done quizzes as open), and only that block; the others have their own queries.
 */
export function blockState<T>(queries: readonly UseQueryResult<unknown, unknown>[], build: () => T): BlockState<T> {
  const failed = queries.filter((q) => q.isError);
  if (failed.length > 0)
    return {
      status: 'error',
      // The failed queries again; the retry failed if any of them still does (#441: the focus after it).
      retry: () =>
        Promise.all(failed.map((q) => q.refetch())).then((results) => ({ isError: results.some((r) => r.isError) })),
    };
  if (queries.some((q) => q.isPending)) return { status: 'loading' };
  return { status: 'ready', data: build() };
}

/** A panel of the overview: its own heading, skeleton, error with a retry and empty state around the content. */
export function Block<T>({
  title,
  state,
  isEmpty,
  empty,
  className,
  children,
}: {
  title: string;
  state: BlockState<T>;
  isEmpty: (data: T) => boolean;
  /** The empty state (text and, if there is a next step, its action). */
  empty: ReactNode;
  className?: string;
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation('dashboard');
  const headingId = useId();
  // #441: once a pressed "Zkusit znovu" has brought the data, the keyboard goes to the heading (after one that failed
  // again, to the new button), not to <body>; nothing moves while it is pending (useRetryFocus).
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryFocus = useRetryFocus(state.status === 'ready', state.status === 'error', headingRef);
  let body: ReactNode;
  if (state.status === 'loading') body = <Skeleton label={t('loading', { title })} rows={2} />;
  else if (state.status === 'error')
    body = (
      <Notification
        tone="danger"
        title={t('error.title', { title })}
        action={
          <button
            type="button"
            className={`${actions.button} ${actions.secondary}`}
            id={retryFocus.retryId}
            onClick={(event) => retryFocus.arm(event.currentTarget, state.retry())}
          >
            {t('error.retry')}
          </button>
        }
      >
        {t('error.text')}
      </Notification>
    );
  else body = isEmpty(state.data) ? <div className={styles.empty}>{empty}</div> : children(state.data);
  return (
    <section className={[styles.panel, className].filter(Boolean).join(' ')} aria-labelledby={headingId}>
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.title}>
        {title}
      </h2>
      {body}
    </section>
  );
}

/** A row of a block's list: the name (a link), a line of details and an action on the right. */
export function Item({
  name,
  meta,
  action,
  children,
}: {
  name: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li className={styles.item}>
      <span className={styles.name}>{name}</span>
      {meta ? <span className={styles.meta}>{meta}</span> : null}
      {action ? <span className={styles.act}>{action}</span> : null}
      {children}
    </li>
  );
}

/** A link that looks like a secondary button (the shell navigates with plain anchors, useLinkNavigation). */
export function ButtonLink({
  href,
  label,
  tone = 'secondary',
  children,
}: {
  href: string;
  /** Accessible name that says which row the action belongs to ("Pokračovat: Kosti"); it starts with the visible text. */
  label?: string;
  tone?: 'primary' | 'secondary';
  children: ReactNode;
}) {
  return (
    <a className={`${actions.button} ${actions[tone]}`} href={href} aria-label={label}>
      {children}
    </a>
  );
}
