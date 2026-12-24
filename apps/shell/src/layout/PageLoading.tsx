import { useTranslation } from '@mish/i18n';
import { SlowSkeleton } from '@mish/ui/skeleton';
import { ShellPage } from './ShellPage';

/** A part of a page whose data may never come. */
export function LoadingStatus({ text }: { text: string }) {
  return <SlowSkeleton label={text} />;
}

/**
 * Placeholder page while the code of a lazy shell page (the documentation, the overview) or of a remote loads: the
 * header stays and the content is a skeleton (#667). It does not take the focus a navigation requested (the real page
 * will). Once it takes long it says so and offers a reload; nothing is typed on a page not shown yet (#756). Its h1
 * "Načítám…" is read, not shown. The skeleton's `data-loading` says it is not the page yet: the e2e
 * suite's `settle()` waits until no `[data-loading]` is left (#483).
 */
export function PageLoading() {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('remote.loading')} titleHidden placeholder>
      <SlowSkeleton label={t('remote.loading')} />
    </ShellPage>
  );
}
