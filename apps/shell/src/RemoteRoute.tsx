import { lazy, useMemo, type ComponentType } from 'react';
import { useLocation } from 'react-router';
import type { RemoteAppProps, RemoteModule, ShellEventBus } from '@mish/mf-config/contract';
import { isFailedLoad, noteFailedLoad } from '@mish/ui/app-header';
import { RequireRole } from './auth/RequireRole';
import { Waiting } from './layout/PageLoading';
import { ShellPage } from './layout/ShellPage';
import { NotFoundPage } from './errors/NotFoundPage';
import { PageFailed } from './errors/PartFailed';
import { correlationIdOf, ServerErrorPage } from './errors/ServerErrorPage';
import { ErrorBoundary } from './ErrorBoundary';
import { remotes, type RemoteName } from './remotes';

/** What a remote's own module failed with: its page was never there. */
const notLoaded = new WeakSet<Error>();

export function lazyRemote(load: () => Promise<RemoteModule>): ComponentType<RemoteAppProps> {
  return lazy(() =>
    load()
      .then((module) => {
        // After a failed preload the same import can resolve with a module that holds no page.
        if (typeof module?.default !== 'function') throw new Error('remote module without a page');
        return module;
      })
      .catch((cause: unknown) => {
        const error = cause instanceof Error ? cause : new Error(String(cause));
        notLoaded.add(error);
        throw error;
      }),
  );
}

/** The remote, or a part of it, did not arrive; any other error happened while it was shown (#756). */
function didNotLoad(error: unknown): boolean {
  if (error instanceof Error && notLoaded.has(error)) return true;
  // This error only: an earlier failed load does not make a later bug one of loading.
  if (!isFailedLoad(error)) return false;
  noteFailedLoad(error);
  return true;
}

// One lazy component per remote, created once: React.lazy caches the loaded module.
export const lazyRemotes: Record<RemoteName, ComponentType<RemoteAppProps>> = {
  models: lazyRemote(remotes.models.load),
  chapters: lazyRemote(remotes.chapters.load),
  quizzes: lazyRemote(remotes.quizzes.load),
  courses: lazyRemote(remotes.courses.load),
};

/**
 * A remote mounted at its base path, behind its own error boundary (MF-06). Its loading page is that of the boundary
 * above the routes (SlowStep.tsx), and it has none of its own: a new one would take the old page away at once (#827).
 */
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
  const { pathname } = useLocation();
  const props = useMemo<RemoteAppProps>(
    () => ({ basePath: remotes[name].basePath, Page: ShellPage, NotFound: NotFoundPage, RequireRole, Waiting, events }),
    [name, events],
  );
  return (
    <ErrorBoundary
      key={name}
      name={`remote ${name}`}
      // #821: a failed view is of the page it came at: Back to another one shows that one.
      resetOn={pathname}
      // Code that did not arrive is "this part did not load" (#667). Anything thrown while the remote is shown is the
      // 500 page, with the correlation id of a failed API request (5xx with X-Request-Id) when the error carries one.
      fallback={(error, code) => {
        const correlationId = correlationIdOf(error);
        return !correlationId && didNotLoad(error) ? (
          <PageFailed atMountPoint code={code} />
        ) : (
          <ServerErrorPage error={error} code={code} atMountPoint />
        );
      }}
    >
      <Remote {...props} />
    </ErrorBoundary>
  );
}
