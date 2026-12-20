import { useTranslation } from '@mish/i18n';
import { ShellPage } from './ShellPage';

/**
 * Placeholder page while the code of a lazy shell page (the documentation, the overview) or of a remote loads. It does
 * not take the focus a navigation requested (the real page will). Its h1 "Načítám…" is a real h1, so `data-loading`
 * says it is not the page yet: the e2e suite's `settle()` waits until no `[data-loading]` is left (#483), as it does
 * for @mish/ui's Skeleton. The attribute means nothing to assistive technology: the status says "Načítám…", and no
 * `aria-busy` is set around it, which could silence that status (as FileList keeps its live region out of one, #44).
 */
export function PageLoading() {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('remote.loading')} placeholder>
      <p role="status" data-loading="">
        {t('remote.loading')}
      </p>
    </ShellPage>
  );
}
