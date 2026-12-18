import { lazy, Suspense, useMemo, type ComponentType } from 'react';
import { useTranslation } from '@mish/i18n';
import type { RemoteAppProps, ShellEventBus } from '@mish/mf-config/contract';
import { RequireRole } from './auth/RequireRole';
import { ShellPage } from './layout/ShellPage';
import { NotFoundPage } from './errors/NotFoundPage';
import { correlationIdOf, ServerErrorPage } from './errors/ServerErrorPage';
import { ErrorBoundary } from './ErrorBoundary';
import { remotes, type RemoteName } from './remotes';

// One lazy component per remote, created once: React.lazy caches the loaded module.
export const lazyRemotes: Record<RemoteName, ComponentType<RemoteAppProps>> = {
  models: lazy(remotes.models.load),
  chapters: lazy(remotes.chapters.load),
  quizzes: lazy(remotes.quizzes.load),
  courses: lazy(remotes.courses.load),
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
    <ShellPage title={t('remote.failedTitle')} atMountPoint>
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
    <ErrorBoundary
      key={name}
      name={`remote ${name}`}
      // A failed API request thrown during render (5xx with X-Request-Id) is the 500 page with its correlation id;
      // anything else is the remote's failure (a missing chunk, a render bug).
      fallback={(error) => {
        const correlationId = correlationIdOf(error);
        return correlationId ? <ServerErrorPage correlationId={correlationId} atMountPoint /> : <RemoteFailed />;
      }}
    >
      <Suspense fallback={<RemoteLoading />}>
        <Remote {...props} />
      </Suspense>
    </ErrorBoundary>
  );
}
