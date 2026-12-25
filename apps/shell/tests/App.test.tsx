// @vitest-environment jsdom
import { render as renderDom, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { configureAuth } from '@mish/auth';
import { remoteNames } from '@mish/mf-config';
import { isRouteTemplate } from '@mish/rum';
import { CHAPTERS_BASE_PATH, COURSES_BASE_PATH } from '@mish/course-context';
import { App } from '../src/App';
import { loadLanding } from '../src/landing/load';
import { ShellPage } from '../src/layout/ShellPage';
import { currentRumRoute, templateOf, UNMATCHED } from '../src/observability/route-template';
import { infoSections, paths } from '../src/paths';
import { remoteForPath, remoteList, remotes } from '../src/remotes';
import { fakeKeycloak } from './auth';

// React's `act` wants this flag; Testing Library sets it only when the test globals exist, which vitest does not provide.
// Without it every update that lands while an `act` scope is open (an async fetch of the page) prints "not configured to
// support act(...)". Testing Library still turns it off for the length of a `waitFor` and back.
const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
beforeAll(() => {
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  delete actEnvironment.IS_REACT_ACT_ENVIRONMENT;
});

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  // These render to a string, where a lazy page is its placeholder: the landing page's file is here, as after bootstrap.
  await loadLanding();
  configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fakeKeycloak(null).environment);
});

const render = (path: string) =>
  renderToString(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </I18nextProvider>,
  );

describe('shell', () => {
  it('mounts exactly the remotes of the release', () => {
    expect([...remoteList].sort()).toEqual([...remoteNames].sort());
  });

  it('#381: the links between the reader and the course pages use the base paths the shell mounts', () => {
    expect([remotes.courses.basePath, remotes.chapters.basePath]).toEqual([COURSES_BASE_PATH, CHAPTERS_BASE_PATH]);
  });

  it('maps a path to the remote mounted under it', () => {
    expect(remoteForPath('/models')).toBe('models');
    expect(remoteForPath('/models/abc')).toBe('models');
    expect(remoteForPath('/chapters/x')).toBe('chapters');
    expect(remoteForPath('/quizzes/q1/attempt')).toBe('quizzes');
    // #381: the course pages are a remote of their own, not a part of chapters.
    expect(remoteForPath('/courses')).toBe('courses');
    expect(remoteForPath('/courses/k1/edit')).toBe('courses');
    expect(remoteForPath('/modelsx')).toBeUndefined();
    expect(remoteForPath('/')).toBeUndefined();
  });

  it('renders the landing page in the template with texts from the catalog', () => {
    const html = render('/');
    expect(html).toContain(`<h1`);
    expect(html).toContain(i18n.t('home.title', { ns: 'shell' }));
    expect(html).toContain(i18n.t('landing:start', { ns: 'shell' }));
    expect(html.match(/<h1/g)).toHaveLength(1);
    // #254: a visitor's calls to action lead to sign-in (the chapters and models are for signed-in users).
    expect(html).toContain('href="/sign-in');
    expect(html).not.toContain('href="/chapters"');
    // #246: no main navigation for a visitor (nor in the pre-rendered landing, the restore is not known yet).
    expect(html).not.toContain(`aria-label="${i18n.t('nav.label', { ns: 'shell' })}"`);
    expect(html).not.toContain('href="/quizzes"');
    expect(html).toContain(i18n.t('skipLink', { ns: 'shell' }));
  });

  it('renders the account menu trigger without the menu code (loaded on first open)', () => {
    const html = render('/');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).not.toContain('role="menu"');
  });

  it('R54: /dashboard is a guarded page of the shell (pending until the session is known), not a 404; `/` stays the public landing page', () => {
    const html = render('/dashboard');
    expect(html).toContain(i18n.t('auth.checking', { ns: 'shell' }));
    expect(html).not.toContain(i18n.t('notFound.title', { ns: 'shell' }));
    expect(render('/')).toContain(i18n.t('landing:start', { ns: 'shell' }));
  });

  it('renders a 404 page for an unknown path', () => {
    expect(render('/nope')).toContain(i18n.t('notFound.title', { ns: 'shell' }));
  });

  it('a visitor’s header has the documentation link and the mode switch (aria-pressed), and no menu button (#61, #655)', () => {
    const html = render('/');
    expect(html).toContain(`href="/help" aria-label="${i18n.t('header.docs', { ns: 'shell' })}"`);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*aria-label="Tmavý režim"/);
    expect(html).not.toContain(`aria-label="${i18n.t('nav.menuLabel', { ns: 'shell' })}"`);
    // Icons are decorative (the name is aria-label), Lucide renders inline SVG.
    expect(html).toMatch(/<svg[^>]*lucide[^>]*aria-hidden="true"/);
  });
});

// W12 → W13: every route the shell declares satisfies the RUM route rule, and RUM gets the router's template.
describe('route templates (RUM, FE-07)', () => {
  const declared = [...Object.values(paths), ...remoteList.map((name) => remotes[name].basePath)];

  it.each(declared)('%s is a valid RUM route template', (path) => {
    expect(isRouteTemplate(path)).toBe(true);
  });

  it('the info sections are anchors of the info page', async () => {
    // A part of its own (App.tsx): it is there once it has loaded.
    const { container, unmount } = renderDom(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter initialEntries={[paths.info]}>
          <App />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await waitFor(() => expect(container.querySelector(`#${infoSections[0]}`)).not.toBeNull(), { timeout: 5000 });
    for (const section of infoSections) expect(container.querySelector(`#${section}`)).not.toBeNull();
    unmount();
  });

  it.each([
    [[{ route: { path: '/help' } }], '/help'],
    [[{ route: { path: '/help/:guideId' } }], '/help/:guideId'],
    [[{ route: { path: '/' } }], '/'],
    [[{ route: { path: '/info' } }], '/info'],
    [[{ route: { path: '/models/*' } }, { route: {} }], '/models'],
    [[{ route: { path: '/models/*' } }, { route: { path: ':modelId' } }], '/models/:modelId'],
    [[{ route: { path: '/models/*' } }, { route: { path: 'new' } }], '/models/new'],
    [[{ route: { path: '/models/*' } }, { route: { path: '*' } }], UNMATCHED],
    [[{ route: { path: '*' } }], UNMATCHED],
    [[{ route: { path: '/models/*' } }], UNMATCHED],
  ])('%j → %s', (matches, template) => {
    expect(templateOf(matches)).toBe(template);
    expect(isRouteTemplate(template)).toBe(true);
  });

  it.each([
    ['/', '/', 'shell'],
    ['/info', '/info', 'shell'],
    ['/neco/co/does-not-exist-123', UNMATCHED, 'shell'],
  ])('rendering %s publishes route %s (never the typed path)', async (path, route, remote) => {
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const container = document.createElement('div');
    const root = createRoot(container);
    await act(async () =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <MemoryRouter initialEntries={[path]}>
            <App />
          </MemoryRouter>
        </I18nextProvider>,
      ),
    );
    expect(currentRumRoute()).toEqual({ route, remote });
    await act(async () => root.unmount());
  });

  // A remote renders the shell's Page inside its own <Routes> (MF-03): the chain includes the remote's route.
  it.each([
    ['/models/sample', '/models/:modelId'],
    ['/models/new', '/models/new'],
    ['/models/jan-novak/x', UNMATCHED],
  ])('a remote page at %s publishes %s with remote "models"', async (path, route) => {
    const { createRoot } = await import('react-dom/client');
    const { act } = await import('react');
    const root = createRoot(document.createElement('div'));
    const remotePage = (
      <Routes>
        <Route path="new" element={<ShellPage title="Nový model">x</ShellPage>} />
        <Route path=":modelId" element={<ShellPage title="Model">x</ShellPage>} />
        <Route path="*" element={<ShellPage title="404">x</ShellPage>} />
      </Routes>
    );
    await act(async () =>
      root.render(
        <I18nextProvider i18n={i18n}>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route path="/models/*" element={remotePage} />
            </Routes>
          </MemoryRouter>
        </I18nextProvider>,
      ),
    );
    expect(currentRumRoute()).toEqual({ route, remote: 'models' });
    await act(async () => root.unmount());
  });
});

// #28: the administration centre of the old system is gone; its addresses lead to the chapter listing.
describe('administration redirect (#28)', () => {
  function Where() {
    return <output data-testid="where">{useLocation().pathname}</output>;
  }
  it.each(['/administration', '/administration/', '/administration/models', '/administration/chapters/x/edit'])(
    '%s → /chapters (replace: Back does not return to the dead address)',
    async (path) => {
      const { createRoot } = await import('react-dom/client');
      const { act } = await import('react');
      const container = document.createElement('div');
      const root = createRoot(container);
      await act(async () =>
        root.render(
          <I18nextProvider i18n={i18n}>
            <MemoryRouter initialEntries={['/', path]} initialIndex={1}>
              <App />
              <Where />
            </MemoryRouter>
          </I18nextProvider>,
        ),
      );
      // The address moves once the page it leads to has come (or has failed to).
      await vi.waitFor(() => expect(container.querySelector('[data-testid="where"]')?.textContent).toBe('/chapters'));
      await act(async () => root.unmount());
    },
  );

  it('a look-alike path is still a 404, not a redirect', () => {
    expect(render('/administrationx')).toContain(i18n.t('notFound.title', { ns: 'shell' }));
  });
});
