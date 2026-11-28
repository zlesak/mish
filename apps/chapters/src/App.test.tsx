import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router';
import { beforeAll, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import type { RemotePageProps, RemoteRoute, RequireRoleProps, ShellEventBus } from '@mish/mf-config/contract';
import ChaptersApp from './App';
import { routes } from './routes';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['chapters'] });
});

const Page = ({ title, children }: RemotePageProps) => (
  <main>
    <h1>{title}</h1>
    {children}
  </main>
);
const NotFound = () => <h1>not found</h1>;
const RequireRole = ({ role, children }: RequireRoleProps) => <div data-require-role={role}>{children}</div>;
const events: ShellEventBus = { emit: () => undefined, on: () => () => undefined };

describe('chapters remote', () => {
  it('renders its page in the shell template under the base path, texts from the catalog', () => {
    const html = renderToString(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/chapters']}>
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
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(html).toContain(`<h1>${i18n.t('page.title', { ns: 'chapters' })}</h1>`);
    expect(html).toContain('data-base-path="/chapters"');
  });

  it('renders the shell 404 page for an unknown path under its base path', () => {
    const html = renderToString(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={['/chapters/neexistuje']}>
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
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(html).toContain('<h1>not found</h1>');
  });

  // W14: the second placeholder scene, so the e2e can prove `three` is downloaded once across both remotes (MF-01).
  const render = (path: string) =>
    renderToString(
      <I18nextProvider i18n={i18n}>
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
        </MemoryRouter>
      </I18nextProvider>,
    );

  it('links from the list to the sample chapter', () => {
    expect(render('/chapters')).toMatch(
      new RegExp(`<a href="/chapters/ukazka"[^>]*>${i18n.t('sample.open', { ns: 'chapters' })}</a>`),
    );
  });

  it('the sample chapter has its own h1 and shows the scene placeholder while the viewer loads', () => {
    const html = render('/chapters/ukazka');
    expect(html).toContain(`<h1>${i18n.t('sample.title', { ns: 'chapters' })}</h1>`);
    expect(html).toContain(i18n.t('sample.loading', { ns: 'chapters' }));
  });

  // M2 (W14): routes.ts is the remote's route list the e2e sweep visits; every listed route is a real page here,
  // with its role guard where it declares one.
  it.each(Object.entries(routes))('listed route %s renders a page, not the 404', (_key, route) => {
    const { path: template, example = '', role } = route as RemoteRoute;
    const path = template.replace(/:[^/]+/, example);
    const html = renderToString(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[path ? `/chapters/${path}` : '/chapters']}>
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
        </MemoryRouter>
      </I18nextProvider>,
    );
    expect(html).not.toContain('<h1>not found</h1>');
    expect(html).toMatch(/<h1>[^<]+<\/h1>/);
    if (role) expect(html).toContain(`data-require-role="${role}"`);
  });
});
