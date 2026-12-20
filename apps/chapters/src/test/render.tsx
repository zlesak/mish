// Renders the remote like the shell does: under its base path, with the shell's page template, 404 page and role guard
// replaced by minimal stand-ins, one QueryClient and the real i18n catalogue. The current location is shown in a
// `data-location` element, so tests can read the URL the remote navigated to.
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { queryDefaults } from '@mish/api-client';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { AppLocaleProvider } from '@mish/ui/locale';
import type { RemotePageProps, RequireRoleProps, ShellEventBus } from '@mish/mf-config/contract';
import { PAGE_TITLE_ID } from '@mish/ui/page';
import ChaptersApp from '../App';

// Every lazily loaded part a test can render, imported once when the test file is collected: React.lazy then resolves
// from the module cache at once, so a test's findBy waits for the page, not for a cold module import that a loaded
// runner (the gate's turbo run) can stretch past the default timeout. Modules a test file mocks (vi.mock is hoisted)
// arrive here as its mock.
await Promise.all([
  import('../list/ChapterList'),
  import('../list/FilterFields'),
  import('../reader/ChapterReader'),
  import('../reader/SceneView'),
  import('../reader/AccessPanel'),
  import('../reader/ReachPanel'),
  import('../reader/Unavailable'),
  import('../editor/History'),
  import('../editor/ConflictDiff'),
  import('@mish/access/form'),
  import('../editor/ChapterEditorPage'),
  import('../editor/content/TiptapEditor'),
  import('../editor/content/Dialogs'),
  import('../import/MoodleImportDialog'),
  import('@mish/ui/drop-zone'),
  import('@mish/ui/progress'),
  import('@mish/ui/dialog'),
  import('@mish/ui/select-dialog'),
  import('@mish/ui/text-field'),
  import('@mish/ui/date-field'),
]);

export const Page = ({ title, actions, children }: RemotePageProps) => (
  <main>
    <h1 id={PAGE_TITLE_ID} tabIndex={-1}>
      {title}
    </h1>
    {actions}
    {children}
  </main>
);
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

function Location() {
  const location = useLocation();
  return <output data-location={`${location.pathname}${location.search}${location.hash}`} />;
}

// No retries by default; a query with its own `retry` rule retries without waiting.
export const testQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
/** The shell's defaults (#410: `queryDefaults`), without waiting between retries: a retry is a request more. */
export const shellQueryClient = () =>
  new QueryClient({ defaultOptions: { ...queryDefaults, queries: { ...queryDefaults.queries, retryDelay: 0 } } });

export function remote(i18n: I18n, path: string, queryClient = testQueryClient()): ReactNode {
  return (
    <I18nextProvider i18n={i18n}>
      {/* As in the shell's Root (#491): React Aria speaks the app language, not jsdom's en-US. */}
      <AppLocaleProvider>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[path]}>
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
          </MemoryRouter>
        </QueryClientProvider>
      </AppLocaleProvider>
    </I18nextProvider>
  );
}

/** The location the remote is at now. */
export const currentLocation = (): string =>
  document.querySelector('[data-location]')?.getAttribute('data-location') ?? '';
