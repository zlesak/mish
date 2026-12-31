// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router';
import { useLinkNavigation } from '../../src/layout/useLinkNavigation';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

// #655: the sheet of the phone menu. It offers what the header offers, and runs the same code for it.
const requestSignOut = vi.fn();
const startTour = vi.fn();
vi.mock('../../src/auth/signOut', () => ({ requestSignOut }));
vi.mock('../../src/tour/state', () => ({ startTour }));

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  delete document.documentElement.dataset['theme'];
});

const t = (key: string) => i18n.t(key, { ns: 'shell' });
const items = [
  { id: 'dashboard' as const, label: 'Přehled', href: '/dashboard', isCurrent: false },
  { id: 'chapters' as const, label: 'Kapitoly', href: '/chapters', isCurrent: true },
];

async function open() {
  const setup = await freshAuth(tokensFor('bart-sub', ['student'], 'Bart Simpson'));
  const { PhoneMenu } = await import('../../src/layout/PhoneMenu');
  await setup.client.restore();
  const close = vi.fn();
  // As the header: a new function every time it renders.
  function Links() {
    useLinkNavigation(useNavigate());
    return null;
  }
  const view = () => (
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <Links />
        <PhoneMenu items={items} close={() => close()} />
      </MemoryRouter>
    </I18nextProvider>
  );
  const { rerender } = render(view());
  return { close, sheet: screen.getByRole('dialog', { name: 'Bart Simpson' }), rerender: () => rerender(view()) };
}

describe('phone menu sheet (#655)', () => {
  it('lists the modules, the current one marked, then profile, results, docs, tour, colour mode and sign-out', async () => {
    const { sheet } = await open();
    const nav = within(sheet).getByRole('navigation', { name: t('nav.label') });
    const modules = within(nav).getAllByRole('link');
    expect(modules.map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([
      ['Přehled', '/dashboard', null],
      ['Kapitoly', '/chapters', 'page'],
    ]);
    const rest = [...sheet.querySelectorAll('a, button')].filter(
      (el) => !nav.contains(el) && el.getAttribute('aria-label') !== t('session.close'),
    );
    expect(rest.map((el) => [el.textContent, el.getAttribute('href')])).toEqual([
      [t('account.profile'), '/profile'],
      [t('account.myResults'), '/quizzes/results'],
      [t('header.docs'), '/help'],
      [t('account.tour'), null],
      [t('header.dark'), null],
      [t('account.signOut'), null],
    ]);
  });

  it('"Odhlásit se" closes the sheet and runs the same sign-out as the header menu', async () => {
    const { close, sheet } = await open();
    fireEvent.click(within(sheet).getByRole('button', { name: t('account.signOut') }));
    expect(close).toHaveBeenCalled();
    expect(requestSignOut).toHaveBeenCalledTimes(1);
    expect(startTour).not.toHaveBeenCalled();
  });

  it('"Prohlídka systému" closes the sheet and starts the tour', async () => {
    const { close, sheet } = await open();
    fireEvent.click(within(sheet).getByRole('button', { name: t('account.tour') }));
    expect(close).toHaveBeenCalled();
    expect(startTour).toHaveBeenCalledTimes(1);
  });

  it('the colour mode switches in place and says whether dark is on', async () => {
    const { close, sheet } = await open();
    const toggle = within(sheet).getByRole('button', { name: t('header.dark') });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    act(() => fireEvent.click(toggle) as never);
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(close).not.toHaveBeenCalled();
  });

  it('a chosen page closes it once the router goes there, the current page included', async () => {
    const { close, sheet } = await open();
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole('link', { name: 'Kapitoly' }));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('stays open while an editor holds the link back to ask about unsaved changes', async () => {
    const { close, sheet, rerender } = await open();
    const guard = (event: Event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    document.addEventListener('click', guard, true);
    fireEvent.click(within(sheet).getByRole('link', { name: 'Kapitoly' }));
    document.removeEventListener('click', guard, true);
    rerender();
    expect(close).not.toHaveBeenCalled();
  });

  it('the close button and Escape close it', async () => {
    const { close, sheet } = await open();
    fireEvent.click(within(sheet).getByRole('button', { name: t('session.close') }));
    fireEvent.keyDown(sheet, { key: 'Escape' });
    expect(close.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe('phone menu sheet of a visitor (NAV-020)', () => {
  it('offers the documentation, the other language and the colour mode', async () => {
    const setup = await freshAuth(null);
    const { PhoneMenu } = await import('../../src/layout/PhoneMenu');
    await setup.client.restore();
    const close = vi.fn();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <PhoneMenu items={[]} close={close} />
        </MemoryRouter>
      </I18nextProvider>,
    );
    const sheet = screen.getByRole('dialog', { name: t('nav.menu') });
    expect(within(sheet).queryByRole('navigation')).toBeNull();
    const rest = [...sheet.querySelectorAll('a, button')].filter(
      (el) => el.getAttribute('aria-label') !== t('session.close'),
    );
    expect(rest.map((el) => el.textContent)).toEqual([t('header.docs'), 'English', t('header.dark')]);
    const language = within(sheet).getByRole('button', { name: 'English' });
    expect(language.getAttribute('lang')).toBe('en');
    await act(async () => fireEvent.click(language));
    await vi.waitFor(() => expect(within(sheet).getByRole('button', { name: 'Čeština' })).toBe(language));
    expect(close).not.toHaveBeenCalled();
    await act(async () => void (await i18n.changeLanguage('cs')));
    localStorage.clear();
  });
});
