// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../test/auth';

// R54 (#63): "Přehled" leads the main navigation of a signed-in user and the word mark leads to it; a visitor has
// neither (the landing page `/` stays public).
let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell'] });
});
afterEach(() => cleanup());

async function renderPage(user: ReturnType<typeof tokensFor> | null, at: string) {
  const setup = await freshAuth(user);
  const { ShellPage } = await import('./ShellPage');
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={[at]}>
        <ShellPage title="Stránka">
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
  it('a signed-in user has "Přehled" first, marked as the current page on /prehled, and the word mark leads there', async () => {
    await renderPage(tokensFor('bart-sub', ['student'], 'Bart'), '/prehled');
    const links = within(nav()).getAllByRole('link');
    expect(links[0]!.textContent).toBe(label('nav.dashboard', { ns: 'shell' }));
    expect(links[0]!.getAttribute('href')).toBe('/prehled');
    expect(links[0]!.getAttribute('aria-current')).toBe('page');
    expect(links.slice(1).map((l) => l.getAttribute('href'))).toEqual(['/chapters', '/models', '/quizzes']);
    for (const l of links.slice(1)) expect(l.getAttribute('aria-current')).toBeNull();
    expect(screen.getAllByRole('link', { name: 'MISH' }).map((l) => l.getAttribute('href'))).toEqual(['/prehled']);
  });

  it('on another page "Přehled" is a plain link', async () => {
    await renderPage(tokensFor('bart-sub', ['student'], 'Bart'), '/chapters');
    const overview = within(nav()).getByRole('link', { name: label('nav.dashboard', { ns: 'shell' }) });
    expect(overview.getAttribute('aria-current')).toBeNull();
  });

  it('a visitor has no overview link and the word mark leads to the landing page', async () => {
    await renderPage(null, '/informace');
    expect(within(nav()).queryByRole('link', { name: label('nav.dashboard', { ns: 'shell' }) })).toBeNull();
    expect(
      within(nav())
        .getAllByRole('link')
        .map((l) => l.getAttribute('href')),
    ).toEqual(['/chapters', '/models', '/quizzes']);
    expect(screen.getAllByRole('link', { name: 'MISH' }).map((l) => l.getAttribute('href'))).toEqual(['/']);
  });
});
