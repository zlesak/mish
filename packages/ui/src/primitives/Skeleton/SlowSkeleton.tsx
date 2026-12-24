import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { reloadForRetry } from './retryReload';
import { Skeleton, type SkeletonProps } from './Skeleton';
import styles from './SlowSkeleton.module.css';

/** A file that neither arrives nor fails says nothing: from then on a reload is offered (#716). */
const SLOW_MS = 10_000;

/**
 * The wait that just ended. One navigation can show two loading pages in turn (the shell's, then the module's own): the
 * second, which takes the first one's place in the same commit, goes on with its time and its focus on the reload.
 */
let ended: { path: string; since: number; at: number; focused: boolean } | undefined;
const HANDOVER_MS = 100;

export interface SlowSkeletonProps extends Pick<SkeletonProps, 'rows' | 'variant'> {
  /** What is loading; read, not shown. */
  label: string;
}

/**
 * The content of a page whose code, or a part whose data, is on its way: a skeleton, and once it takes long a said
 * reason and a reload (#756). For what holds nothing typed yet.
 */
export function SlowSkeleton({ label, ...shapes }: SlowSkeletonProps) {
  const { t } = useTranslation('common');
  const [slow, setSlow] = useState(false);
  const retryRef = useRef<HTMLButtonElement>(null);
  const refocusRef = useRef(false);
  useLayoutEffect(() => {
    const path = window.location.pathname;
    const now = Date.now();
    const goesOn = ended?.path === path && now - ended.at >= 0 && now - ended.at < HANDOVER_MS ? ended : undefined;
    const since = goesOn?.since ?? now;
    refocusRef.current = goesOn?.focused ?? false;
    const timer = setTimeout(() => setSlow(true), Math.max(0, SLOW_MS - (now - since)));
    return () => {
      clearTimeout(timer);
      // Read now, not at mount: the button is there only once the wait was long.
      // eslint-disable-next-line @eslint-react/exhaustive-deps, react-hooks/exhaustive-deps
      const button = retryRef.current;
      ended = { path, since, at: Date.now(), focused: button !== null && document.activeElement === button };
    };
  }, []);
  useEffect(() => {
    if (slow && refocusRef.current && document.activeElement === document.body) {
      retryRef.current?.focus({ preventScroll: true });
    }
  }, [slow]);
  return (
    <>
      {/* One region from the start, outside anything aria-busy: a change of its text is read, a new region may not be. */}
      <p role="status" className={slow ? undefined : styles.unseen}>
        {slow ? t('lazySlow') : label}
      </p>
      {slow ? (
        <button ref={retryRef} type="button" className={styles.retry} onClick={reloadForRetry}>
          {t('lazyFailed.retry')}
        </button>
      ) : null}
      <Skeleton {...shapes} />
    </>
  );
}
