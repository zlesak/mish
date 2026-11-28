import { lazy, Suspense, useMemo, type ComponentType } from 'react';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps, ShellEventBus } from '@mish/mf-config/contract';
import { RequireRole } from './auth/RequireRole';
import { ShellPage } from './layout/ShellPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ErrorBoundary } from './ErrorBoundary';
import { remotes, type RemoteName } from './remotes';

// One lazy component per remote, created once: React.lazy caches the loaded module.
export const lazyRemotes: Record<RemoteName, ComponentType<RemoteAppProps>> = {
  models: lazy(remotes.models.load),
  chapters: lazy(remotes.chapters.load),
};

function RemoteLoading() {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('remote.loading')} placeholder>
      <p role="status">{t('remote.loading')}</p>
    </ShellPage>
  );
}

function RemoteFailed() {
  const { t } = useTranslation('shell');
  return (
    <ShellPage title={t('remote.failedTitle')}>
      <p role="alert">{t('remote.failed')}</p>
    </ShellPage>
  );
}

/** A remote mounted at its base path, behind its own error boundary (MF-06) and loading state. */
export function RemoteRoute({
  name,
  remote: Remote,
  events,
}: {
  name: RemoteName;
  /** `lazyRemotes[name]`, created once at module level. */
  remote: ComponentType<RemoteAppProps>;
  events: ShellEventBus;
}) {
  const props = useMemo<RemoteAppProps>(
    () => ({ basePath: remotes[name].basePath, Page: ShellPage, NotFound: NotFoundPage, RequireRole, events }),
    [name, events],
  );
  return (
    <ErrorBoundary key={name} name={`remote ${name}`} fallback={<RemoteFailed />}>
      <Suspense fallback={<RemoteLoading />}>
        <Remote {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
