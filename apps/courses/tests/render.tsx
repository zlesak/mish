// Renders the remote like the shell does: under its base path, with the shell's page template, 404 page and role guard
// replaced by minimal stand-ins, one QueryClient and the real i18n catalogue. The current location is shown in a
// `data-location` element, so tests can read the URL the remote navigated to.
import { act, type ComponentType, useLayoutEffect, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  BrowserRouter,
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useNavigate,
  type NavigateFunction,
} from 'react-router';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import type { RemotePageProps, RequireRoleProps, ShellEventBus } from '@mish/mf-config/contract';
import { PAGE_TITLE_ID, watchHistorySteps } from '@mish/ui/page';
import CoursesApp from '../src/App';

// Every lazily loaded part a test can render, imported once when the test file is collected: React.lazy then resolves
// from the module cache at once, so a test's findBy waits for the page, not for a cold module import that a loaded
// runner (the gate's turbo run) can stretch past the default timeout.
await Promise.all([
  import('../src/CourseList'),
  import('../src/FilterFields'),
  import('@mish/ui/filter-combo-box'),
  import('../src/CoursePage'),
  import('../src/CourseEditor'),
  import('../src/groups/GroupList'),
  import('../src/groups/GroupDetail'),
  import('../src/groups/JoinByCode'),
  import('@mish/access/form'),
  import('@mish/ui/dialog'),
  import('@mish/ui/select-dialog'),
  import('@mish/ui/text-field'),
  import('@mish/ui/date-field'),
]);

export const Page = ({ title, actions, children, sceneContent }: RemotePageProps) => {
  const heading = (
    <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
      {title}
    </h1>
  );
  return (
    <main>
      {sceneContent ? (
        sceneContent(heading)
      ) : (
        <>
          {heading}
          {actions}
        </>
      )}
      {children}
    </main>
  );
};
const notFound = 'not found';
// The shell's NotFoundPage renders through its page template: the same h1 (PAGE_TITLE_ID, tabIndex -1, #443).
export const NotFound = () => (
  <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
    {notFound}
  </h1>
);
export const RequireRole = ({ role, children }: RequireRoleProps) => <div data-require-role={role}>{children}</div>;
export const events: ShellEventBus = { emit: () => undefined, on: () => () => undefined };

export const loadI18n = (): Promise<I18n> => createI18n({ namespaces: ['courses', 'access', 'groups'] });

/** The router's `navigate`: a test leaves the page the way a link or Back of the shell would. */
export let goTo: NavigateFunction;

function Location() {
  const location = useLocation();
  const navigate = useNavigate();
  // A layout effect: it runs within the commit. A test goes on as soon as the page is in the DOM, and a passive effect
  // may still be waiting then, which would leave `goTo` with the router of an earlier render.
  useLayoutEffect(() => {
    goTo = navigate;
  });
  return <output data-location={`${location.pathname}${location.search}${location.hash}`} />;
}

// No retries by default; a query with its own `retry` rule retries without waiting.
export const testQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });

export function remote(
  i18n: I18n,
  path: string,
  queryClient = testQueryClient(),
  Router: ComponentType<{ initialEntries?: string[]; children: ReactNode }> = MemoryRouter,
): ReactNode {
  return (
    <I18nextProvider i18n={i18n}>
      {/* As in the shell's Root (#491): React Aria speaks the app language, not jsdom's en-US. */}
      <AppLocaleProvider>
        <QueryClientProvider client={queryClient}>
          <Router initialEntries={[path]}>
            <Routes>
              <Route
                path="/courses/*"
                element={
                  <CoursesApp
                    basePath="/courses"
                    Page={Page}
                    NotFound={NotFound}
                    RequireRole={RequireRole}
                    events={events}
                  />
                }
              />
            </Routes>
            <Location />
          </Router>
        </QueryClientProvider>
      </AppLocaleProvider>
    </I18nextProvider>
  );
}

/** The location the remote is at now. */
export const currentLocation = (): string =>
  document.querySelector('[data-location]')?.getAttribute('data-location') ?? '';

/** Under the shell's router: the address bar and the history are the browser's own. */
export function browserRemote(i18n: I18n, path: string): ReactNode {
  window.history.pushState(null, '', path);
  // As the shell does before its router mounts: the leave guard is asked about Back and Forward.
  watchHistorySteps();
  return remote(i18n, path, undefined, BrowserRouter);
}

/** Back (-1) or Forward (1) of the browser; jsdom's traversal is asynchronous, the guard's own step comes after it. */
export async function browserStep(delta: number): Promise<void> {
  await act(async () => {
    window.history.go(delta);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}
