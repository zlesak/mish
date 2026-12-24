import { useEffect, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import { Skeleton } from '@mish/ui/skeleton';
import { reloadForRetry } from '../errors/retry';
import actions from './actions.module.css';
import styles from './PageLoading.module.css';
import { ShellPage } from './ShellPage';

/** A file that neither arrives nor fails says nothing: from then on a reload is offered (#716). */
const SLOW_MS = 10_000;

/** True once something has been on its way for long. */
function useSlow(enabled: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [enabled]);
  return slow;
}

function ReloadButton() {
  const { t } = useTranslation('shell');
  return (
    <button type="button" className={`${actions.button} ${actions.secondary}`} onClick={reloadForRetry}>
      {t('error.retry')}
    </button>
  );
}

/** The content of a page that is on its way: a skeleton, and once it takes long a said reason and a way out. */
function Waiting({ text, slow }: { text: string; slow: boolean }) {
  const { t } = useTranslation('shell');
  return (
    <>
      {/* One region from the start, outside anything aria-busy: a change of its text is read, a new region may not be. */}
      <p role="status" className={slow ? undefined : styles.unseen}>
        {slow ? t('remote.slow') : text}
      </p>
      {slow ? <ReloadButton /> : null}
      <Skeleton />
    </>
  );
}

/** A part of a page whose data may never come. */
export function LoadingStatus({ text }: { text: string }) {
  return <Waiting text={text} slow={useSlow(true)} />;
}

/**
 * Placeholder page while the code of a lazy shell page (the documentation, the overview) or of a remote loads: the
 * header stays and the content is a skeleton (#667). It does not take the focus a navigation requested (the real page
 * will). Its h1 "Načítám…" is read, not shown. The skeleton's `data-loading` says it is not the page yet: the e2e
 * suite's `settle()` waits until no `[data-loading]` is left (#483).
 */
export function PageLoading({ offerRetry }: { offerRetry?: boolean }) {
  const { t } = useTranslation('shell');
  const slow = useSlow(offerRetry === true);
  return (
    <ShellPage title={t('remote.loading')} titleHidden placeholder>
      <Waiting text={t('remote.loading')} slow={slow} />
    </ShellPage>
  );
}
