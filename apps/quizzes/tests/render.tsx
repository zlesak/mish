// Renders the remote like the shell does: under its base path, with the shell's page template, 404 page and role guard
// replaced by minimal stand-ins, one QueryClient and the real i18n catalogue. The current location is shown in a
// `data-location` element, so tests can read the URL the remote navigated to.
import { act, useEffect, useLayoutEffect, type ComponentType, type ReactNode } from 'react';
import { vi } from 'vitest';
import { render as rtlRender, screen } from '@testing-library/react';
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
import { queryDefaults } from '@mish/api-client';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import type { RemotePageProps, RequireRoleProps, ShellEventBus } from '@mish/mf-config/contract';
import { PAGE_TITLE_ID, watchHistorySteps } from '@mish/ui/page';
import QuizzesApp from '../src/App';
import { START_STATE } from '../src/routes';

// Every lazily loaded part a test can render, imported once when the test file is collected: React.lazy then resolves
// from the module cache at once, so a test's findBy waits for the page, not for a cold module import that a loaded
// runner (the gate's turbo run) can stretch past the default timeout. Modules a test file mocks (vi.mock is hoisted)
// arrive here as its mock.
await Promise.all([
  import('../src/list/QuizList'),
  import('../src/detail/QuizDetail'),
  import('../src/editor/QuizEditorPage'),
  import('../src/editor/TimeExceptions'),
  import('../src/player/QuizPlayerPage'),
  import('../src/result/QuizResultPage'),
  import('../src/results/MyResultsPage'),
  import('../src/overview/QuizOverviewPage'),
  import('../src/overview/QuestionQuality'),
  import('../src/overview/StudyImpact'),
]);
export const Page = ({ title, actions, children, sceneContent }: RemotePageProps) => {
  const h1 = (
    <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
      {title}
    </h1>
  );
  return (
    <main>
      {sceneContent ? (
        sceneContent(h1)
      ) : (
        <>
          {h1}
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
export const RequireRole = ({ role, children }: RequireRoleProps) => (
  <div data-require-role={role ?? 'any'}>{children}</div>
);
export const events: ShellEventBus = { emit: () => undefined, on: () => () => undefined };

export const loadI18n = (): Promise<I18n> =>
  createI18n({ namespaces: ['shell', 'quizzes', 'quiz-editor', 'quiz-time', 'quiz-player', 'quiz-results'] });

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
  return (
    <output
      data-location={`${location.pathname}${location.search}${location.hash}`}
      data-state={JSON.stringify(location.state)}
    />
  );
}

export const testQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
/** The shell's defaults (#410: `queryDefaults`), without waiting between retries: a retry is a request more. */
export const shellQueryClient = () =>
  new QueryClient({ defaultOptions: { ...queryDefaults, queries: { ...queryDefaults.queries, retryDelay: 0 } } });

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
                path="/quizzes/*"
                element={
                  <QuizzesApp
                    basePath="/quizzes"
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

/** A memory history that arrives at its entry as after a press on "Spustit kvíz": an in-app step that asks to start. */
function PressedStart({ initialEntries, children }: { initialEntries?: string[]; children: ReactNode }) {
  return (
    <MemoryRouter initialEntries={['/']}>
      <Press to={initialEntries![0]!}>{children}</Press>
    </MemoryRouter>
  );
}

function Press({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname === '/') void navigate(to, { state: START_STATE });
  }, [navigate, pathname, to]);
  return pathname === '/' ? null : children;
}

/** The attempt page as the student reaches it with "Spustit kvíz" (#714). */
export const started = (i18n: I18n, path: string): ReactNode => remote(i18n, path, undefined, PressedStart);

/** The location the remote is at now. */
export const currentLocation = (): string =>
  document.querySelector('[data-location]')?.getAttribute('data-location') ?? '';

/** The state of the history entry the remote is at. */
export const currentState = (): unknown =>
  JSON.parse(document.querySelector('[data-state]')?.getAttribute('data-state') ?? 'null');

/**
 * Renders `path` once and waits for its page, then unmounts: the first render of a file pays for the cold paths (React
 * Aria, i18next, the lazy chunks resolving), which on a loaded runner took longer than findBy's 1 s. Done in
 * `beforeAll` (hookTimeout 10 s, not the test's 1 s), so the tests themselves wait only for their own page. Needs the
 * file's persona signed in first (`await fakeAuth(...).restore()`).
 */
export async function warmUp(i18n: I18n, path: string): Promise<void> {
  const { unmount } = rtlRender(remote(i18n, path));
  await screen.findByRole('heading', { level: 1 }, { timeout: 8000 });
  unmount();
}

/**
 * An API that has nothing: every request is a 404 problem. For the routing tests, which pin the page and the guard of a
 * route and must not depend on a network (the pages ask the API for their quiz or listing).
 */
export function stubEmptyApi(): void {
  vi.stubGlobal(
    'fetch',
    async () =>
      new Response(JSON.stringify({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }),
  );
}

/** The same under the shell's router: the address bar, fragment links and history are the browser's own. */
export function browserRemote(i18n: I18n, path: string): ReactNode {
  // As the shell does before its router mounts: the leave guard is asked about Back and Forward.
  watchHistorySteps();
  // The state an in-app link leaves: its key is what a fragment link loses.
  window.history.pushState({ usr: null, key: 'in-app', idx: 1 }, '', path);
  return remote(i18n, path, undefined, BrowserRouter);
}

/** A fragment link (the header's "Přeskočit na obsah"): the browser follows it itself and the router hears popstate. */
export async function followFragment(): Promise<void> {
  const link = Object.assign(document.createElement('a'), { href: '#main-content' });
  document.body.append(link);
  await act(async () => {
    link.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  link.remove();
}

/** Back (-1) or Forward (1) of the browser; jsdom's traversal is asynchronous, the guard's own step comes after it. */
export async function browserStep(delta: number): Promise<void> {
  await act(async () => {
    window.history.go(delta);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}
