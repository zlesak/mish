import { lazy, useState, type ComponentType } from 'react';
import { useTranslation } from '@mish/i18n';
import actions from '../layout/actions.module.css';
import { reportBoundaryError } from '../observability/rum';
import { ErrorView } from './ErrorView';
import { reloadForRetry } from './retry';
import { useJustSaved } from './saved';
import { newFaultCode } from './faultCode';

// The shell's parts retry by reloading the page: they hold nothing typed, and LazySection (@mish/ui/notification) would
// add its entry to the first load of every route (nfr.md). The content gets the focus afterwards (retry.ts).

/** `React.lazy` with `Failed` in the place of a module that does not load; `PageFailed` gets the code reported. */
export function lazyOr<P>(load: () => Promise<{ default: ComponentType<P> }>, Failed: ComponentType) {
  return lazy(() =>
    load().catch((error: unknown) => {
      // Only a whole page shows a code; a part of one says none, so none is sent for it.
      const code = Failed === PageFailed ? newFaultCode() : undefined;
      reportBoundaryError(error, code);
      return { default: (code ? () => <PageFailed code={code} /> : Failed) as ComponentType<P> };
    }),
  );
}

/** A lazy part of a page of the shell that did not load. */
export function PartFailed({ name }: { name?: string }) {
  const { t } = useTranslation('shell');
  return (
    <div>
      {/* A page with several parts says which one is missing (#667). */}
      <p role="alert">{name ? t('remote.partFailed', { part: name }) : t('remote.failed')}</p>
      <button type="button" className={`${actions.button} ${actions.secondary}`} onClick={reloadForRetry}>
        {t('error.retry')}
      </button>
    </div>
  );
}

/** A whole page under the header that did not load: a remote (at its mount point) or a lazy page of the shell. */
export function PageFailed({ atMountPoint, code }: { atMountPoint?: boolean; code?: string | undefined }) {
  const { t } = useTranslation('shell');
  const saved = useJustSaved();
  // Without a connection a reload would leave the application for the browser's own error page.
  const [offline] = useState(() => !navigator.onLine);
  const [stillOffline, setStillOffline] = useState(false);
  const retry = () => (navigator.onLine ? reloadForRetry() : setStillOffline(true));
  let text = saved ? t('remote.failedSaved') : t('remote.failedText');
  if (offline) text = saved ? t('offline.textSaved') : t('offline.text');
  return (
    <ErrorView
      kind={offline ? 'offline' : 'part'}
      title={offline ? t('offline.title') : t('remote.failedTitle')}
      atMountPoint={atMountPoint}
      // Without a connection the report cannot leave: nothing would be found by the code.
      code={offline ? undefined : code}
      text={<span role="alert">{text}</span>}
      hint={<span role="status">{stillOffline ? t('offline.still') : ''}</span>}
    >
      <button type="button" className={`${actions.button} ${actions.primary}`} onClick={retry}>
        {t('error.retry')}
      </button>
    </ErrorView>
  );
}
