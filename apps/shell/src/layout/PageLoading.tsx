import { useEffect, useState } from 'react';
import { useTranslation } from '@mish/i18n';
import actions from './actions.module.css';
import { ShellPage } from './ShellPage';

/** A file that neither arrives nor fails says nothing: from then on a reload is offered (#716). */
const SLOW_MS = 10_000;

/**
 * Placeholder page while the code of a lazy shell page (the documentation, the overview) or of a remote loads. It does
 * not take the focus a navigation requested (the real page will). Its h1 "Načítám…" is a real h1, so `data-loading`
 * says it is not the page yet: the e2e suite's `settle()` waits until no `[data-loading]` is left (#483), as it does
 * for @mish/ui's Skeleton. The attribute means nothing to assistive technology: the status says "Načítám…", and no
 * `aria-busy` is set around it, which could silence that status (as FileList keeps its live region out of one, #44).
 */
export function PageLoading({ offerRetry }: { offerRetry?: boolean }) {
  const { t } = useTranslation('shell');
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!offerRetry) return;
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [offerRetry]);
  return (
    <ShellPage title={t('remote.loading')} placeholder>
      <p role="status" data-loading="">
        {slow ? t('remote.slow') : t('remote.loading')}
      </p>
      {slow ? (
        <button
          type="button"
          className={`${actions.button} ${actions.secondary}`}
          onClick={() => window.location.reload()}
        >
          {t('error.retry')}
        </button>
      ) : null}
    </ShellPage>
  );
}
