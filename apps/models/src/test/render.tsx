// Renders the remote like the shell does: under its base path, with the shell's page template, 404 page and role guard
// replaced by minimal stand-ins, one QueryClient and the real i18n catalogue.
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { RemotePageProps, RequireRoleProps, ShellEventBus } from '@mish/mf-config/contract';
import ModelsApp from '../App';

const otherPage = 'Informace';
/** The shell's template: a header link outside the remote (for the leave guard) and the page's h1. */
export const Page = ({ title, actions, children }: RemotePageProps) => (
  <>
    <nav>
      <a href="/informace">{otherPage}</a>
    </nav>
    <main>
      <h1>{title}</h1>
      {actions}
      {children}
    </main>
  </>
);

/** Where the router is now (`screen.getByTestId('where')`). */
function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}
const notFound = 'not found';
export const NotFound = () => <h1>{notFound}</h1>;
export const RequireRole = ({ role, children }: RequireRoleProps) => <div data-require-role={role}>{children}</div>;
export const events: ShellEventBus = { emit: () => undefined, on: () => () => undefined };

export const loadI18n = (): Promise<I18n> => createI18n({ namespaces: ['models', 'viewer'] });

export function remote(i18n: I18n, path: string, queryClient = new QueryClient()): ReactNode {
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[path]}>
          <Where />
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
                />
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>
  );
}
