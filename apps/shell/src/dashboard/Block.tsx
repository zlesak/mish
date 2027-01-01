import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from '@mish/i18n';
import { Button } from '@mish/ui/button';
import { Notification, useRetryFocus, type RetryOutcome } from '@mish/ui/notification';
import { Skeleton } from '@mish/ui/skeleton';
import actions from '../layout/actions.module.css';
import styles from './Dashboard.module.css';

/** What one block shows: its data are on the way, one of them failed (R55: that block only), or it can be drawn. */
export type BlockState<T> =
  /**
   * `again`: every query still on its way has answered before (a failed one that is asked again). `offline`: one of
   * them waits for the connection.
   */
  | { readonly status: 'loading'; readonly again: boolean; readonly offline: boolean }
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
  const pending = queries.filter((q) => q.isPending);
  if (pending.length > 0)
    return { status: 'loading', again: pending.every((q) => q.isFetched), offline: pending.some((q) => q.isPaused) };
  return { status: 'ready', data: build() };
}

/** How long the overview waits for its blocks before it shows those that have answered. */
const PATIENCE_MS = 1000;

/**
 * Whether the overview still holds its blocks back (NAV-016). Their heights are unknown until they answer, so a block
 * that answers late would push those under it: `above` are the blocks with another one under them, and the grid is shown
 * once each of them has answered, with its data or its error (on a return, also one that failed before). A slow one holds the page back for a while only. Once
 * shown, never held again (a retry loads in place).
 */
export function useHold(above: readonly BlockState<unknown>[]): boolean {
  const answered = above.every((state) => state.status !== 'loading' || state.again);
  const [shown, setShown] = useState(false);
  const [patienceOver, setPatienceOver] = useState(false);
  useEffect(() => {
    if (shown) return;
    const timer = setTimeout(() => setPatienceOver(true), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [shown]);
  if (!shown && (answered || patienceOver)) setShown(true);
  return !shown;
}

/**
 * The grid of the blocks, `blocks` being every one on the page. While it is held, they are there but unseen (each asks
 * for its data at once) under one loading message. Offline, one note says why some are still empty; they load by
 * themselves once back.
 */
export function BlockGrid({
  holding,
  blocks,
  children,
}: {
  holding: boolean;
  blocks: readonly BlockState<unknown>[];
  children: ReactNode;
}) {
  const { t } = useTranslation('dashboard');
  const offline = blocks.some((state) => state.status === 'loading' && state.offline);
  // The region that says it is on the page before its text, or the text would not be announced.
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setMounted(true));
    return () => clearTimeout(timer);
  }, []);
  const note = mounted && offline;
  return (
    <div>
      <p role="status" className={styles.spoken}>
        {note ? `${t('offline.title')}. ${t('offline.text')}` : ''}
      </p>
      {note ? (
        // Seen only: it is said by the region above.
        <div className={styles.note} aria-hidden="true">
          <Notification tone="warning" live="off" title={t('offline.title')}>
            {t('offline.text')}
          </Notification>
        </div>
      ) : null}
      <div className={styles.holder}>
        {holding ? (
          <div className={styles.waiting}>
            <Skeleton label={t('loadingAll')} rows={4} />
          </div>
        ) : null}
        <div className={holding ? `${styles.grid} ${styles.unseen}` : styles.grid}>{children}</div>
      </div>
    </div>
  );
}

/** A panel of the overview: its own heading, skeleton, error with a retry and empty state around the content. */
export function Block<T>({
  title,
  state,
  isEmpty,
  empty,
  className,
  headingRef: givenHeadingRef,
  children,
}: {
  title: string;
  state: BlockState<T>;
  isEmpty: (data: T) => boolean;
  /** The empty state (text and, if there is a next step, its action). */
  empty: ReactNode;
  className?: string;
  /** The block's heading, for a caller that sends the keyboard there. */
  headingRef?: RefObject<HTMLHeadingElement | null>;
  children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation('dashboard');
  const headingId = useId();
  // #441: once a pressed "Zkusit znovu" has brought the data, the keyboard goes to the heading, not to <body>.
  const ownHeadingRef = useRef<HTMLHeadingElement>(null);
  const headingRef = givenHeadingRef ?? ownHeadingRef;
  const retryFocus = useRetryFocus(state.status === 'ready', state.status === 'error', headingRef);
  // A retry on its way keeps the message and its button, busy, so the keyboard stays in the block.
  const [asked, setAsked] = useState<'no' | 'pending' | 'answered'>('no');
  const [failures, setFailures] = useState(0);
  const retrying = asked !== 'no';
  // "It failed again" is about the last retry: nothing of it once the block has had its data.
  if (failures > 0 && state.status === 'ready') setFailures(0);
  // The answer is shown once the block's state has it, which may be a render after the request's own promise.
  if (asked === 'answered' && state.status !== 'loading') {
    setAsked('no');
    if (state.status === 'error') setFailures(failures + 1);
  }
  const retry = (button: HTMLButtonElement) => {
    if (state.status !== 'error' || retrying) return;
    // WebKit gives a clicked button no focus.
    button.focus();
    setAsked('pending');
    const outcome = state.retry();
    retryFocus.arm(button, outcome);
    void outcome.then(() => setAsked('answered'));
  };
  let body: ReactNode;
  if (state.status === 'error' || (retrying && state.status === 'loading'))
    body = (
      <Notification
        tone="danger"
        title={t('error.title', { title })}
        action={
          <Button
            variant="secondary"
            id={retryFocus.retryId}
            isPending={retrying}
            pendingLabel={t('loading', { title })}
            onPress={(event) => retry(event.target as HTMLButtonElement)}
          >
            {t('error.retry')}
          </Button>
        }
      >
        {/* A new node each time, so that a repeated failure is announced again. */}
        {failures > 0 ? <span key={failures}>{t('error.again')}</span> : null}
      </Notification>
    );
  else if (state.status === 'loading') body = <Skeleton label={t('loading', { title })} rows={2} />;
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
  keep,
  children,
}: {
  name: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
  /** Shown on a phone also past the three rows a block has there. */
  keep?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={styles.item} data-keep={keep || undefined}>
      <span className={styles.name}>{name}</span>
      {meta ? <div className={styles.meta}>{meta}</div> : null}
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
