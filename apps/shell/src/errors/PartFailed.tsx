import { lazy, useState, type ComponentType } from 'react';
import { useLocation } from 'react-router';
import { useTranslation } from '@mish/i18n';
import { ShellPage } from '../layout/ShellPage';
import actions from '../layout/actions.module.css';
import { reportBoundaryError } from '../observability/rum';

// The shell's parts retry by reloading the page: they hold nothing typed, and LazySection (@mish/ui/notification) would
// add its entry to the first load of every route (nfr.md).

/** Longer than a chunk may take to fail (120 s). */
const SAVED_SAYS_MS = 5 * 60_000;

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
export function PartFailed({ saved }: { saved?: boolean }) {
  const { t } = useTranslation('shell');
  return (
    <div>
      <p role="alert">{saved ? t('remote.failedSaved') : t('remote.failed')}</p>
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
  // A form's save led here (useLeaveGuard's `release`): the person must not think that it was lost (#716).
  // Only for a while: the entry keeps its state, and a visit much later has nothing to say about that save.
  const savedAt = (useLocation().state as { savedAt?: number } | null)?.savedAt;
  const [now] = useState(Date.now);
  const saved = savedAt !== undefined && now - savedAt < SAVED_SAYS_MS;
  return (
    <ShellPage title={t('remote.failedTitle')} atMountPoint={atMountPoint}>
      <PartFailed saved={saved} />
    </ShellPage>
  );
}
