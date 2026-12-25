// @vitest-environment jsdom
// #234: the header menu must not be replaced under the user while the shell's silent session restore runs
// (own file: the auth client is a singleton that must still be restoring here).
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { configureAuth } from '@mish/auth';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { fakeKeycloak, tokensFor } from '../auth';
import { AccountMenu } from '../../src/layout/AccountMenu';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  await import('@mish/ui/menu');
});
afterEach(() => cleanup());

describe('account menu during the silent session restore', () => {
  it('stays a disabled trigger until the restore ends, so no menu opens that would then be replaced', async () => {
    const fake = fakeKeycloak(tokensFor('bart-sub', ['student'], 'Bart'));
    let release: () => void = () => undefined;
    fake.environment.silentSignin.mockImplementation(
      () =>
        new Promise<string>((resolve) => (release = () => resolve('https://app/auth-callback.html#code=c&state=s'))),
    );
    const client = configureAuth({ authority: 'https://app/auth/realms/mish', clientId: 'mish-spa' }, fake.environment);
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <AccountMenu />
        </MemoryRouter>
      </I18nextProvider>,
    );
    const pending = client.restore();
    const trigger = screen.getByRole('button', { name: i18n.t('account.menu', { ns: 'shell' }) });
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    expect(trigger.getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByRole('link', { name: i18n.t('account.signIn', { ns: 'shell' }) })).toBeNull();
    fireEvent.click(trigger);
    expect(screen.queryByRole('menuitem')).toBeNull();
    await act(async () => {
      await vi.waitFor(() => expect(fake.environment.silentSignin).toHaveBeenCalled());
      release();
      await pending;
    });
    const ready = screen.getByRole('button', { name: i18n.t('account.signedInAs', { ns: 'shell', name: 'Bart' }) });
    expect((ready as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(ready);
    expect(await screen.findByRole('menuitem', { name: i18n.t('account.profile', { ns: 'shell' }) })).toBeTruthy();
  });
});
