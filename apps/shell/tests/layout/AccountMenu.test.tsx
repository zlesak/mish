// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { configureAuth, getAuthClient } from '@mish/auth';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { fakeKeycloak, tokensFor } from '../auth';
import { AccountMenu } from '../../src/layout/AccountMenu';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  configureAuth(
    { authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' },
    fakeKeycloak(tokensFor('bart-sub', ['student'], 'Bart')).environment,
  );
  await getAuthClient().restore();
  await import('@mish/ui/menu');
});
afterEach(() => cleanup());

function Path() {
  return <output>{useLocation().pathname}</output>;
}

describe('account menu of a signed-in user', () => {
  it.each([
    ['account.profile', '/profile'],
    ['account.myResults', '/quizzes/results'],
  ] as const)('#762: %s goes there in the application, not by a new page load', async (item, path) => {
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <AccountMenu />
          <Path />
        </MemoryRouter>
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: i18n.t('account.signedInAs', { ns: 'shell', name: 'Bart' }) }));
    const link = await screen.findByRole('menuitem', { name: i18n.t(item, { ns: 'shell' }) });
    fireEvent.click(link);
    expect(screen.getByRole('status').textContent).toBe(path);
  });

  it('leads to Moje výsledky of the quizzes remote (#61) next to the profile', async () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <AccountMenu />
        </MemoryRouter>
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: i18n.t('account.signedInAs', { ns: 'shell', name: 'Bart' }) }));
    const results = await screen.findByRole('menuitem', { name: i18n.t('account.myResults', { ns: 'shell' }) });
    expect(results.getAttribute('href')).toBe('/quizzes/results');
    expect(screen.getByRole('menuitem', { name: i18n.t('account.profile', { ns: 'shell' }) })).toBeTruthy();
  });

  it('#655: the whole name is in the tooltip of the button, which may show it shortened or as an icon', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <AccountMenu />
        </MemoryRouter>
      </I18nextProvider>,
    );
    const name = i18n.t('account.signedInAs', { ns: 'shell', name: 'Bart' });
    const button = screen.getByRole('button', { name });
    expect(button.closest('[title]')!.getAttribute('title')).toBe(name);
    expect(button.querySelector('svg')!.getAttribute('aria-hidden')).toBe('true');
  });
});
