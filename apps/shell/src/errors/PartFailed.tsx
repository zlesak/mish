import { lazy, type ComponentType } from 'react';
import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';
import actions from '../layout/actions.module.css';
import { reportBoundaryError } from '../observability/rum';

// The shell's parts retry by reloading the page: they hold nothing typed, and LazySection (@mish/ui/notification) would
// add its entry to the first load of every route (nfr.md).

/** `React.lazy` with `Failed` in the place of a module that does not load. */
export function lazyOr<P>(load: () => Promise<{ default: ComponentType<P> }>, Failed: ComponentType) {
  return lazy(() =>
    load().catch((error: unknown) => {
      reportBoundaryError(error);
      return { default: Failed as ComponentType<P> };
    }),
  );
}

/** A lazy part of a page of the shell that did not load. */
export function PartFailed() {
  const { t } = useTranslation('shell');
  return (
    <div>
      <p role="alert">{t('remote.failed')}</p>
      <button
        type="button"
        className={`${actions.button} ${actions.secondary}`}
        onClick={() => window.location.reload()}
      >
        {t('error.retry')}
      </button>
    </div>
  );
}

/** A whole page under the header that did not load: a remote (at its mount point) or a lazy page of the shell. */
export function PageFailed({ atMountPoint }: { atMountPoint?: boolean }) {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('remote.failedTitle')} atMountPoint={atMountPoint}>
      <PartFailed />
    </ShellPage>
  );
}
