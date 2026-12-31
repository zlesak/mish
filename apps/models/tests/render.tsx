// Renders the remote like the shell does: under its base path, with the shell's page template, 404 page and role guard
// replaced by minimal stand-ins, one QueryClient and the real i18n catalogue.
import { act, Suspense, useLayoutEffect, type ComponentType, type ReactNode } from 'react';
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
import type { RemoteAppProps, RemotePageProps, RequireRoleProps, ShellEventBus } from '@mish/mf-config/contract';
import { PAGE_TITLE_ID, watchHistorySteps } from '@mish/ui/page';
import ModelsApp from '../src/App';

// The remote's lazy chunks (pages, dialogs, picker, scene) are imported while the test file is collected: a page that
// first loads them inside a test competes with a loaded machine for the 1 s of `findBy` (the gate's parallel turbo run).
await Promise.all([
  import('../src/detail/ModelDetailPage'),
  import('../src/detail/Scene'),
  import('../src/detail/ProblemAreas'),
  import('../src/form/ModelForm'),
  import('../src/listing/FilterFields'),
  import('../src/listing/ModelList'),
  import('@mish/ui/dialog'),
  import('@mish/ui/select-dialog'),
]);

const otherPage = 'Informace';
/** The shell's template: a header link outside the remote (for the leave guard) and the page's h1. */
export const Page = ({ title, actions, children, sceneContent }: RemotePageProps) => {
  const h1 = (
    <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
      {title}
    </h1>
  );
  return (
    <>
      <nav>
        <a href="/info">{otherPage}</a>
      </nav>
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
    </>
  );
};

/** The router's `navigate`: a test leaves the page the way a link or Back of the shell would. */
export let goTo: NavigateFunction;

/** Where the router is now (`screen.getByTestId('where')`). */
function Where() {
  const location = useLocation();
  const navigate = useNavigate();
  // A layout effect, as in the other remotes: `goTo` is set by the commit itself, not some time after it.
  useLayoutEffect(() => {
    goTo = navigate;
  });
  return (
    <div data-testid="where" data-search={location.search}>
      {location.pathname}
    </div>
  );
}

/** The query of the current URL (`?q=…`), e.g. to check that a listing keeps the whole search text in a shared link. */
export const currentSearch = (): string =>
  document.querySelector('[data-testid="where"]')?.getAttribute('data-search') ?? '';

/** The shell's defaults (#410: `queryDefaults`), without waiting between retries: a retry is a request more. */
export const shellQueryClient = () =>
  new QueryClient({ defaultOptions: { ...queryDefaults, queries: { ...queryDefaults.queries, retryDelay: 0 } } });
const notFound = 'not found';
// The shell's NotFoundPage renders through its page template: the same h1 (PAGE_TITLE_ID, tabIndex -1, #443).
export const NotFound = () => (
  <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
    {notFound}
  </h1>
);
export const RequireRole = ({ role, children }: RequireRoleProps) => <div data-require-role={role}>{children}</div>;
export const events: ShellEventBus = { emit: () => undefined, on: () => () => undefined };

export const loadI18n = (): Promise<I18n> => createI18n({ namespaces: ['models', 'viewer', 'analytics'] });

export function remote(
  i18n: I18n,
  path: string,
  queryClient = new QueryClient(),
  Router: ComponentType<{ initialEntries?: string[]; children: ReactNode }> = MemoryRouter,
  contract: Partial<RemoteAppProps> = {},
): ReactNode {
  return (
    <I18nextProvider i18n={i18n}>
      {/* As in the shell's Root (#491): React Aria speaks the app language, not jsdom's en-US. */}
      <AppLocaleProvider>
        <QueryClientProvider client={queryClient}>
          <Router initialEntries={[path]}>
            <Where />
            {/* The shell's boundary above its routes: the remote has none for its pages (#827). */}
            <Suspense fallback={null}>
              <Routes>
                <Route
                  path="/models/*"
                  element={
                    <ModelsApp
                      basePath="/models"
                      Page={Page}
                      NotFound={NotFound}
                      RequireRole={RequireRole}
                      events={events}
                      {...contract}
                    />
                  }
                />
              </Routes>
            </Suspense>
          </Router>
        </QueryClientProvider>
      </AppLocaleProvider>
    </I18nextProvider>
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
