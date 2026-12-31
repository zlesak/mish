// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';
import { LANGUAGE_KEY } from '../../src/prefs/storage';

// NAV-020: somebody who is not signed in switches the language in the header.
let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  await i18n.changeLanguage('cs');
});

async function renderPage(user: ReturnType<typeof tokensFor> | null, restore = true) {
  const setup = await freshAuth(user);
  const { ShellPage } = await import('../../src/layout/ShellPage');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/info']}>
        <ShellPage title="Stránka">
          <p>obsah</p>
        </ShellPage>
      </MemoryRouter>
    </I18nextProvider>,
  );
  if (restore) await act(() => setup.client.restore());
}

const banner = () => screen.getByRole('banner');
const switchTo = (name: string) => within(banner()).getByRole('button', { name });

describe('language switch of a visitor', () => {
  it('names the other language in that language, switches at once, keeps the focus and remembers the choice', async () => {
    await renderPage(null);
    const button = switchTo('English');
    expect(button.getAttribute('lang')).toBe('en');
    button.focus();
    await act(async () => fireEvent.click(button));
    await vi.waitFor(() => expect(i18n.language).toBe('en'));
    expect(localStorage.getItem(LANGUAGE_KEY)).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    const back = switchTo('Čeština');
    expect(back).toBe(button);
    expect(back.getAttribute('lang')).toBe('cs');
    expect(document.activeElement).toBe(back);
    expect(within(banner()).getByRole('link', { name: 'Sign in' })).toBeTruthy();
  });

  it('works for the visit where storage is forbidden', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    await renderPage(null);
    await act(async () => fireEvent.click(switchTo('English')));
    await vi.waitFor(() => expect(switchTo('Čeština')).toBeTruthy());
    expect(i18n.language).toBe('en');
  });

  it('is not offered to a signed-in user, who has it in the profile', async () => {
    await renderPage(tokensFor('bart-sub', ['student'], 'Bart'));
    expect(screen.queryByRole('button', { name: 'English' })).toBeNull();
  });

  it('is not offered before it is known who is here', async () => {
    await renderPage(null, false);
    expect(screen.queryByRole('button', { name: 'English' })).toBeNull();
  });

  it('on a phone the visitor has the menu button beside "Přihlásit se", which stays in the row', async () => {
    await renderPage(null);
    const menu = within(banner()).getByRole('button', { name: i18n.t('nav.menu', { ns: 'shell' }) });
    expect(menu.textContent).toBe('');
    // The sign-in of the signed-in phone's waiting is by this mark (e2e/lib/session.ts).
    expect(menu.hasAttribute('data-tour')).toBe(false);
    expect(within(banner()).getByRole('link', { name: 'Přihlásit se' }).hasAttribute('data-phone-keep')).toBe(true);
  });
});
