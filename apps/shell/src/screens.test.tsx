// @vitest-environment jsdom
// Shell screens of W13 (#61 header, #62 profile, #68 cookie notice): component tests over the real components.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { COOKIES_KEY, LANGUAGE_KEY, THEME_KEY } from './prefs/storage';
import { freshAuth, tokensFor } from './test/auth';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
});
beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  vi.resetModules();
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await i18n.changeLanguage('cs');
});

const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, { ns: 'shell', ...options });
const wrap = (node: React.ReactNode, path = '/') => (
  <I18nextProvider i18n={i18n}>
    <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
  </I18nextProvider>
);

describe('mode switch in the header (#61)', () => {
  // DEVCR-V5 NIT 1: a toggle button keeps one name; only aria-pressed changes (not "Switch to light mode, pressed").
  it('one fixed name, aria-pressed follows dark mode, the choice is remembered', async () => {
    const { ThemeToggle } = await import('./layout/ThemeToggle');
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
    const { ThemeToggle } = await import('./layout/ThemeToggle');
    render(wrap(<ThemeToggle />));
    expect(screen.getByRole('button', { name: t('header.dark') }).getAttribute('aria-pressed')).toBe('true');
  });

  it('still switches when storage is blocked (not remembered, no crash)', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { ThemeToggle } = await import('./layout/ThemeToggle');
    render(wrap(<ThemeToggle />));
    fireEvent.click(screen.getByRole('button', { name: t('header.dark') }));
    expect(document.documentElement.dataset['theme']).toBe('dark');
  });
});

describe('cookie notice (#68)', () => {
  it('first visit: information with a link to the cookies section and one button; "Rozumím" hides it for good', async () => {
    const { CookieNotice } = await import('./cookies/CookieNotice');
    const view = render(wrap(<CookieNotice />));
    const region = screen.getByRole('region', { name: t('cookies.label') });
    expect(
      within(region)
        .getByRole('link', { name: t('cookies.more') })
        .getAttribute('href'),
    ).toBe('/informace#cookies');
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
    const again = await import('./cookies/CookieNotice');
    render(wrap(<again.CookieNotice />));
    expect(screen.queryByRole('region', { name: t('cookies.label') })).toBeNull();
  });
});

describe('profile (#62 for v1)', () => {
  async function renderProfile(roles: string[]) {
    const setup = await freshAuth(tokensFor('alice', roles, 'Alice Učitelová'));
    const { ProfilePage } = await import('./profile/ProfilePage');
    render(wrap(<ProfilePage />, '/profil'));
    await act(() => setup.client.restore());
    return setup;
  }

  it('account: name, every realm role with its origin (D2), and the Keycloak account console', async () => {
    await renderProfile(['student', 'teacher']);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(t('profile.title'));
    expect(screen.getByText('Alice Učitelová')).toBeTruthy();
    const dd = screen.getByText(t('profile.roles')).nextElementSibling as HTMLElement;
    const roles = within(dd)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(roles).toEqual([
      `${t('profile.role', { role: 'student' })} · ${t('profile.origin', { role: 'student' })}`,
      `${t('profile.role', { role: 'teacher' })} · ${t('profile.origin', { role: 'teacher', group: 'MISH-ucitele' })}`,
    ]);
    expect(roles[1]).toContain('MISH-ucitele');
    expect(screen.getByRole('link', { name: t('profile.manage') }).getAttribute('href')).toBe(
      `${window.location.origin}/auth/realms/mish/account`,
    );
  });

  it('an administrator sees the MISH-spravci group as the origin of admin', async () => {
    await renderProfile(['student', 'admin']);
    expect(screen.getByText('MISH-spravci', { exact: false })).toBeTruthy();
  });

  it('appearance: light / dark / system as one radio group, remembered; system clears data-theme', async () => {
    await renderProfile(['student']);
    const group = screen.getByRole('group', { name: t('profile.appearance') });
    const radios = within(group).getAllByRole('radio');
    expect(radios.map((r) => (r as HTMLInputElement).labels?.[0]?.textContent)).toEqual([
      t('profile.theme', { mode: 'light' }),
      t('profile.theme', { mode: 'dark' }),
      t('profile.theme', { mode: 'system' }),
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
    const group = screen.getByRole('group', { name: t('profile.language') });
    await act(async () => {
      fireEvent.click(within(group).getByRole('radio', { name: 'English' }));
    });
    expect(localStorage.getItem(LANGUAGE_KEY)).toBe('en');
    expect(await screen.findByRole('heading', { level: 1, name: 'My profile' })).toBeTruthy();
  });
});
