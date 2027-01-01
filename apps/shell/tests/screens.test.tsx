// @vitest-environment jsdom
// Shell screens of W13 (#61 header, #62 profile, #68 cookie notice): component tests over the real components.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { BROWSER_STORAGE } from '../src/info/browserStorage';
import { COOKIES_KEY, LANGUAGE_KEY, THEME_KEY } from '../src/prefs/storage';
import { freshAuth, tokensFor } from './auth';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  vi.resetModules();
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await i18n.changeLanguage('cs');
});

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'shell', ...options });
const wrap = (node: React.ReactNode, path = '/') => (
  <I18nextProvider i18n={i18n}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
    </QueryClientProvider>
  </I18nextProvider>
);

describe('mode switch in the header (#61)', () => {
  // DEVCR-V5 NIT 1: a toggle button keeps one name; only aria-pressed changes (not "Switch to light mode, pressed").
  it('one fixed name, aria-pressed follows dark mode, the choice is remembered', async () => {
    const { ThemeToggle } = await import('../src/layout/ThemeToggle');
    render(wrap(<ThemeToggle />));
    const toDark = screen.getByRole('button', { name: t('header.dark') });
    expect(toDark.getAttribute('aria-pressed')).toBe('false');
    expect(toDark.getAttribute('title')).toBe(t('header.dark'));
    fireEvent.click(toDark);
    const toLight = screen.getByRole('button', { name: t('header.dark') });
    expect(toLight).toBe(toDark);
    expect(toLight.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    fireEvent.click(toLight);
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
  });

  it('starts from the remembered mode', async () => {
    localStorage.setItem(THEME_KEY, 'dark');
    const { ThemeToggle } = await import('../src/layout/ThemeToggle');
    render(wrap(<ThemeToggle />));
    expect(screen.getByRole('button', { name: t('header.dark') }).getAttribute('aria-pressed')).toBe('true');
  });

  it('still switches when storage is blocked (not remembered, no crash)', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ThemeToggle } = await import('../src/layout/ThemeToggle');
    render(wrap(<ThemeToggle />));
    fireEvent.click(screen.getByRole('button', { name: t('header.dark') }));
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });
});

describe('cookie notice (#68)', () => {
  it('first visit: information with a link to the cookies section and one button; "Rozumím" hides it for good', async () => {
    const { CookieNotice } = await import('../src/cookies/CookieNotice');
    const view = render(wrap(<CookieNotice />));
    const region = screen.getByRole('region', { name: t('cookies.label') });
    expect(
      within(region)
        .getByRole('link', { name: t('cookies.more') })
        .getAttribute('href'),
    ).toBe('/info#cookies');
    expect(within(region).getAllByRole('button')).toHaveLength(1);
    const root = document.documentElement;
    expect(root.dataset['cookieBar']).toBeDefined();
    expect(root.style.getPropertyValue('--mish-cookie-bar-height')).toBe('0px');
    fireEvent.click(within(region).getByRole('button', { name: t('cookies.ok') }));
    expect(root.dataset['cookieBar']).toBeUndefined();
    expect(root.style.getPropertyValue('--mish-cookie-bar-height')).toBe('');
    expect(screen.queryByRole('region', { name: t('cookies.label') })).toBeNull();
    expect(localStorage.getItem(COOKIES_KEY)).toBe('1');
    view.unmount();
    vi.resetModules();
    const again = await import('../src/cookies/CookieNotice');
    render(wrap(<again.CookieNotice />));
    expect(screen.queryByRole('region', { name: t('cookies.label') })).toBeNull();
  });
});

describe('information page: contents and sections (#666)', () => {
  it('each section has its anchor, can take the focus and is in the contents', async () => {
    await freshAuth(tokensFor('alice', ['student'], 'Alice'));
    const { InfoPage } = await import('../src/info/InfoPage');
    const { infoSections } = await import('../src/paths');
    render(wrap(<InfoPage />, '/info'));
    const contents = screen.getByRole('navigation', { name: t('info.contents') });
    expect([...contents.querySelector('ul')!.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(
      infoSections.map((id) => `#${id}`),
    );
    for (const id of infoSections) expect(document.getElementById(id)!.getAttribute('tabindex')).toBe('-1');
    expect(screen.getAllByText(t('info:placeholder'))).toHaveLength(infoSections.length);
  });
});

describe('information page: what the browser keeps (#474, #1003)', () => {
  // The list itself is held against the sources by tools/guards/tests/browser-storage.test.ts.
  it('the cookies section says each group of the list and shows its names, in each language', async () => {
    // The page is public: shown to a visitor (the session is never restored), its header still asks the auth client.
    await freshAuth(tokensFor('alice', ['student'], 'Alice'));
    const { InfoPage } = await import('../src/info/InfoPage');
    for (const language of ['cs', 'en']) {
      await act(() => i18n.changeLanguage(language));
      const view = render(wrap(<InfoPage />, '/info'));
      const cookies = screen.getByRole('region', { name: t('info.cookies') });
      for (const [group, names] of Object.entries(BROWSER_STORAGE)) {
        const title = i18n.t(`info:storage.${group}.title`);
        const heading = within(cookies).getByRole('heading', { level: 3, name: title });
        expect(heading.nextElementSibling?.textContent, group).toBe(i18n.t(`info:storage.${group}.text`));
        for (const name of names) expect(cookies.textContent, `${language}: ${name}`).toContain(name);
      }
      // The privacy section points there for what is kept in the browser.
      expect(screen.getByRole('region', { name: t('info.privacy') }).textContent, language).toContain(
        t('info.cookies'),
      );
      view.unmount();
    }
  });

  // What the guard of the sources does not read: the scripts served as written and the gateway.
  it('the served scripts and the gateway store nothing and set no cookie', () => {
    const read = (file: string) => readFileSync(path.resolve(import.meta.dirname, '..', file), 'utf8');
    for (const script of readdirSync(path.resolve(import.meta.dirname, '../public')).filter((f) => f.endsWith('.js'))) {
      expect(read(`public/${script}`), script).not.toMatch(/setItem|indexedDB|caches\.|serviceWorker|document\.cookie/);
    }
    expect(read('../../infra/nginx/templates/default.conf.template')).not.toMatch(/Set-Cookie|proxy_cookie|userid /i);
  });
});

describe('profile (#62 for v1)', () => {
  async function renderProfile(roles: string[]) {
    // "Moje studium" (AN-6) of a student asks the API; these tests are about the rest of the profile (MyStudy.test.tsx).
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          chapters: { inProgress: 0, completed: 0 },
          weakSpots: [],
          recommendations: [],
          quizAverages: [],
        }),
      ),
    );
    const setup = await freshAuth(tokensFor('alice', roles, 'Alice Učitelová'));
    const { ProfilePage } = await import('../src/profile/ProfilePage');
    render(wrap(<ProfilePage />, '/profile'));
    await act(() => setup.client.restore());
    return setup;
  }

  it('#666: the name stands above the page without a heading "Účet"; a teacher has no contents', async () => {
    await renderProfile(['student', 'teacher']);
    expect(screen.getByRole('term').textContent).toBe(t('profile:name'));
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      t('study:notice.staff.title'),
      t('profile:settings'),
    ]);
    expect(screen.queryByRole('navigation', { name: t('info.contents') })).toBeNull();
  });

  it('#666: a student has contents linking to each section of the profile', async () => {
    await renderProfile(['student']);
    const contents = screen.getByRole('navigation', { name: t('info.contents') });
    const links = [...contents.querySelector('ul')!.querySelectorAll('a')];
    expect(links.map((a) => [a.getAttribute('href'), a.textContent])).toEqual([
      ['#study', t('study:title')],
      ['#groups', t('profile:groups.title')],
      ['#learning-data', t('profile:data.title')],
      ['#settings', t('profile:settings')],
    ]);
    for (const link of links) expect(document.querySelector(link.getAttribute('href')!)).not.toBeNull();
    // The anchors name nothing a second time.
    for (const title of [t('study:title'), t('profile:data.title')])
      expect(screen.queryByRole('group', { name: title })).toBeNull();
  });

  it("account: only the name – no roles, no link to the identity provider's account console", async () => {
    await renderProfile(['student', 'teacher']);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(t('profile:title'));
    expect(screen.getByText('Alice Učitelová')).toBeTruthy();
    expect(screen.queryByText(t('profile.role', { role: 'teacher' }))).toBeNull();
    expect(screen.queryByText('MISH-ucitele', { exact: false })).toBeNull();
    expect(document.querySelector('a[href*="/account"]')).toBeNull();
  });

  it('appearance: light / dark / system as one radio group, remembered; system clears data-theme', async () => {
    await renderProfile(['student']);
    const group = screen.getByRole('group', { name: t('profile:appearance') });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => (r as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      t('profile:theme', { mode: 'light' }),
      t('profile:theme', { mode: 'dark' }),
      t('profile:theme', { mode: 'system' }),
    ]);
    expect((radios[2] as HTMLInputElement).checked).toBe(true);
    fireEvent.click(radios[1]!);
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    fireEvent.click(radios[2]!);
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(localStorage.getItem(THEME_KEY)).toBe('system');
  });

  it('language: switching to English re-renders the page in English and is remembered', async () => {
    await renderProfile(['student']);
    const group = screen.getByRole('group', { name: t('profile:language') });
    await act(async () => {
      fireEvent.click(within(group).getByRole('radio', { name: 'English' }));
    });
    expect(localStorage.getItem(LANGUAGE_KEY)).toBe('en');
    expect(await screen.findByRole('heading', { level: 1, name: 'My profile' })).toBeTruthy();
  });
});

describe('information page: the accessibility statement (#1003)', () => {
  it('names the act, the directive, the standard and who hears complaints, and claims no conformity', async () => {
    await freshAuth(tokensFor('alice', ['student'], 'Alice'));
    const { InfoPage } = await import('../src/info/InfoPage');
    for (const language of ['cs', 'en']) {
      await act(() => i18n.changeLanguage(language));
      const view = render(wrap(<InfoPage />, '/info'));
      const text = screen.getByRole('region', { name: t('info.accessibility') }).textContent;
      for (const named of ['99/2019', '2016/2102', 'EN 301 549', 'pristupnost@dia.gov.cz'])
        expect(text, `${language}: ${named}`).toContain(named);
      const region = screen.getByRole('region', { name: t('info.accessibility') });
      expect(
        within(region)
          .getByRole('link', { name: i18n.t('info:accessibilityAuthorityPage') })
          .getAttribute('href'),
      ).toContain('https://www.dia.gov.cz/');
      // 515/2020 Sb. is the decree on published information (Act 106/1999 Sb.), not on accessibility.
      expect(text, language).not.toContain('515/2020');
      for (const key of ['accessibilityText', 'accessibilityStatus', 'accessibilityComplaint'])
        expect(text, `${language}: ${key}`).toContain(i18n.t(`info:${key}`));
      view.unmount();
    }
    await act(() => i18n.changeLanguage('cs'));
  });
});
