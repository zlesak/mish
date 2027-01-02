// Renders the remote like the shell does: under its base path, with the shell's page template, 404 page and role guard
// replaced by minimal stand-ins, one QueryClient and the real i18n catalogue. The current location is shown in a
// `data-location` element, so tests can read the URL the remote navigated to.
import { act, useLayoutEffect, type ComponentType, type ReactNode } from 'react';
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
import ChaptersApp from '../src/App';

// Every lazily loaded part a test can render, imported once when the test file is collected: React.lazy then resolves
// from the module cache at once, so a test's findBy waits for the page, not for a cold module import that a loaded
// runner (the gate's turbo run) can stretch past the default timeout. Modules a test file mocks (vi.mock is hoisted)
// arrive here as its mock.
await Promise.all([
  import('../src/list/ChapterList'),
  import('../src/list/FilterFields'),
  import('../src/reader/ChapterReader'),
  import('../src/reader/SceneView'),
  import('../src/reader/AccessPanel'),
  import('../src/reader/ReachPanel'),
  import('../src/reader/Unavailable'),
  import('../src/editor/VersionsPage'),
  import('../src/editor/ConflictDiff'),
  import('@mish/access/form'),
  import('../src/editor/ChapterEditorPage'),
  import('../src/editor/content/TiptapEditor'),
  import('../src/editor/content/Dialogs'),
  import('../src/import/MoodleImportDialog'),
  import('@mish/ui/drop-zone'),
  import('@mish/ui/progress'),
  import('@mish/ui/dialog'),
  import('@mish/ui/select-dialog'),
  import('@mish/ui/text-field'),
  import('@mish/ui/date-field'),
]);

// jsdom draws nothing: the reader asks for WebGL 2 before it lays out a chapter, and here there is one.
if (typeof HTMLCanvasElement !== 'undefined')
  HTMLCanvasElement.prototype.getContext = (() => ({ getExtension: () => null })) as never;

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

export const loadI18n = (): Promise<I18n> => createI18n({ namespaces: ['chapters', 'viewer', 'access', 'analytics'] });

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
                path="/chapters/*"
                element={
                  <ChaptersApp
                    basePath="/chapters"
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
