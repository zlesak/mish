import { useEffect, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { reloadForRetry } from './retryReload';
import { Skeleton, type SkeletonProps } from './Skeleton';
import styles from './SlowSkeleton.module.css';

/** A file that neither arrives nor fails says nothing: from then on a reload is offered (#716). */
const SLOW_MS = 10_000;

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
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      {/* One region from the start, outside anything aria-busy: a change of its text is read, a new region may not be. */}
      <p role="status" className={slow ? undefined : styles.unseen}>
        {slow ? t('lazySlow') : label}
      </p>
      {slow ? (
        <button type="button" className={styles.retry} onClick={reloadForRetry}>
          {t('lazyFailed.retry')}
        </button>
      ) : null}
      <Skeleton {...shapes} />
    </>
  );
}
