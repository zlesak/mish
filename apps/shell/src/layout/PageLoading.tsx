import { useEffect, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import actions from './actions.module.css';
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
    <button type="button" className={`${actions.button} ${actions.secondary}`} onClick={() => window.location.reload()}>
      {t('error.retry')}
    </button>
  );
}

/** "Načítám…" of a part of a page whose data may never come, with the same offer. */
export function LoadingStatus({ text }: { text: string }) {
  const { t } = useTranslation('shell');
  const slow = useSlow(true);
  return (
    <>
      <p role="status">{slow ? t('remote.slow') : text}</p>
      {slow ? <ReloadButton /> : null}
    </>
  );
}

/**
 * Placeholder page while the code of a lazy shell page (the documentation, the overview) or of a remote loads. It does
 * not take the focus a navigation requested (the real page will). Its h1 "Načítám…" is a real h1, so `data-loading`
 * says it is not the page yet: the e2e suite's `settle()` waits until no `[data-loading]` is left (#483), as it does
 * for @mish/ui's Skeleton. The attribute means nothing to assistive technology: the status says "Načítám…", and no
 * `aria-busy` is set around it, which could silence that status (as FileList keeps its live region out of one, #44).
 */
export function PageLoading({ offerRetry }: { offerRetry?: boolean }) {
  const { t } = useTranslation('shell');
  const slow = useSlow(offerRetry === true);
  return (
    <ShellPage title={t('remote.loading')} placeholder>
      <p role="status" data-loading="">
        {slow ? t('remote.slow') : t('remote.loading')}
      </p>
      {slow ? <ReloadButton /> : null}
    </ShellPage>
  );
}
