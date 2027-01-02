// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

// R54 (#63): "Přehled" leads the main navigation of a signed-in user and the word mark leads to it; a visitor has
// neither (the landing page `/` stays public).
let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(() => cleanup());

async function renderPage(user: ReturnType<typeof tokensFor> | null, at: string, scene?: boolean) {
  const setup = await freshAuth(user);
  const { ShellPage } = await import('../../src/layout/ShellPage');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[at]}>
        <ShellPage title="Stránka" {...(scene === undefined ? {} : { scene })}>
          <p>obsah</p>
        </ShellPage>
      </MemoryRouter>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
}

const nav = () => screen.getByRole('navigation', { name: i18n.t('nav.label', { ns: 'shell' }) });
const label = (key: string, options: { ns: string }) => i18n.t(key, options);

describe('header navigation (R54)', () => {
  it('a signed-in user has "Přehled" first, marked as the current page on /dashboard; the word mark leads to the home page (#246)', async () => {
    await renderPage(tokensFor('bart-sub', ['student'], 'Bart'), '/dashboard');
    const links = within(nav()).getAllByRole('link');
    expect(links[0]!.textContent).toBe(label('nav.dashboard', { ns: 'shell' }));
    expect(links[0]!.getAttribute('href')).toBe('/dashboard');
    expect(links[0]!.getAttribute('aria-current')).toBe('page');
    expect(links.slice(1).map((l) => l.getAttribute('href'))).toEqual(['/models', '/chapters', '/quizzes', '/courses']);
    for (const l of links.slice(1)) expect(l.getAttribute('aria-current')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'MISH' }).map((l) => l.getAttribute('href'))).toEqual(['/']);
  });

  // #457: Přehled · Modely · Kapitoly · Kvízy · Kurzy (the order a teacher builds content in); #1060: who manages groups
  // has "Skupiny" before Kurzy, as the group comes before the course granted to it.
  const student = tokensFor('bart-sub', ['student'], 'Bart');
  const managers = [
    ['a teacher', tokensFor('alice-sub', ['student', 'teacher'], 'Alice')],
    ['an admin', tokensFor('carol-sub', ['student', 'admin'], 'Carol')],
    ['a teacher who is an admin', tokensFor('dana-sub', ['student', 'teacher', 'admin'], 'Dana')],
  ] as const;
  const targets = () => {
    const links = within(nav()).getAllByRole('link');
    return {
      labels: links.map((l) => l.textContent),
      hrefs: links.map((l) => l.getAttribute('href')),
      current: links.filter((l) => l.getAttribute('aria-current') === 'page').map((l) => l.getAttribute('href')),
    };
  };
  const labels = (...keys: string[]) => keys.map((key) => label(`nav.${key}`, { ns: 'shell' }));

  it('a student has Přehled · Modely · Kapitoly · Kvízy · Kurzy, by label and target (#457)', async () => {
    await renderPage(student, '/courses');
    expect(targets()).toEqual({
      labels: labels('dashboard', 'models', 'chapters', 'quizzes', 'courses'),
      hrefs: ['/dashboard', '/models', '/chapters', '/quizzes', '/courses'],
      current: ['/courses'],
    });
  });

  it.each(managers)('%s has also Skupiny, before Kurzy (#1060)', async (_, user) => {
    await renderPage(user, '/courses');
    expect(targets()).toEqual({
      labels: labels('dashboard', 'models', 'chapters', 'quizzes', 'groups', 'courses'),
      hrefs: ['/dashboard', '/models', '/chapters', '/quizzes', '/courses/groups', '/courses'],
      current: ['/courses'],
    });
  });

  it.each(['/courses/groups', '/courses/groups/g1'])('on %s only Skupiny is current (#1060)', async (path) => {
    await renderPage(managers[0][1], path);
    expect(targets().current).toEqual(['/courses/groups']);
  });

  it.each(['/courses/join', '/courses/c1'])('on %s Kurzy is current, not Skupiny (#1060)', async (path) => {
    await renderPage(managers[0][1], path);
    expect(targets().current).toEqual(['/courses']);
  });

  it('on another page "Přehled" is a plain link', async () => {
    await renderPage(tokensFor('bart-sub', ['student'], 'Bart'), '/chapters');
    const overview = within(nav()).getByRole('link', { name: label('nav.dashboard', { ns: 'shell' }) });
    expect(overview.getAttribute('aria-current')).toBeNull();
  });

  it('a visitor has no main navigation (chapters, courses, models and quizzes are for signed-in users, #246), the word mark leads home and "Přihlásit" is offered', async () => {
    await renderPage(null, '/info');
    expect(screen.queryByRole('navigation', { name: i18n.t('nav.label', { ns: 'shell' }) })).toBeNull();
    for (const href of ['/dashboard', '/chapters', '/courses', '/models', '/quizzes'])
      expect(document.querySelector(`header a[href="${href}"]`)).toBeNull();
    expect(screen.getAllByRole('link', { name: 'MISH' }).map((l) => l.getAttribute('href'))).toEqual(['/']);
    const signIn = within(screen.getByRole('banner')).getByRole('link', {
      name: i18n.t('account.signIn', { ns: 'shell' }),
    });
    expect(signIn.getAttribute('href')).toBe('/sign-in?return=%2Finfo');
    expect(
      within(screen.getByRole('banner')).queryByRole('button', { name: i18n.t('account.menu', { ns: 'shell' }) }),
    ).toBeNull();
  });
});

// #655: on a narrow header one button stands for the navigation and the account.
describe('header menu button on a phone (#655)', () => {
  const menuName = (current?: string) =>
    current
      ? i18n.t('nav.menuLabelAt', { ns: 'shell', current: label(current, { ns: 'shell' }) })
      : label('nav.menuLabel', { ns: 'shell' });

  it('carries the name of the current module', async () => {
    await renderPage(tokensFor('bart-sub', ['student'], 'Bart'), '/courses/join');
    const button = screen.getByRole('button', { name: menuName('nav.courses') });
    expect(button.textContent).toBe(label('nav.courses', { ns: 'shell' }));
  });

  it('is "Skupiny" on a teacher’s group page (#1060)', async () => {
    await renderPage(tokensFor('alice-sub', ['student', 'teacher'], 'Alice'), '/courses/groups');
    const button = screen.getByRole('button', { name: menuName('nav.groups') });
    expect(button.textContent).toBe(label('nav.groups', { ns: 'shell' }));
  });

  it('is "Menu" outside the modules', async () => {
    await renderPage(tokensFor('bart-sub', ['student'], 'Bart'), '/info');
    expect(screen.getByRole('button', { name: menuName() }).textContent).toBe(label('nav.menu', { ns: 'shell' }));
  });

  it('a visitor has one without the modules: the icon alone, named "Menu" (NAV-020)', async () => {
    await renderPage(null, '/info');
    const button = within(screen.getByRole('banner')).getByRole('button', { name: label('nav.menu', { ns: 'shell' }) });
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.textContent).toBe('');
  });
});

// #659: `scene` of RemotePageProps reaches the page template, whose mark makes the header stay at the top.
describe('a screen with a scene (#659)', () => {
  const mark = () => screen.getByRole('main').parentElement!.getAttribute('data-page');

  it('is marked when a page asks for it', async () => {
    await renderPage(null, '/info', true);
    expect(mark()).toBe('scene');
  });

  it('is not by default', async () => {
    await renderPage(null, '/info');
    expect(mark()).toBeNull();
  });
});
