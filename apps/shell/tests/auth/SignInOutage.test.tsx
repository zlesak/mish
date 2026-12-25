// @vitest-environment jsdom
// The sign-in service does not answer: the pages and the re-login say so.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// Each test imports a fresh @mish/auth (vi.resetModules); on a loaded machine the first import can take seconds.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { freshAuth, tokensFor } from '../auth';

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  await Promise.all([import('@mish/ui/dialog'), import('@mish/ui/button'), import('@mish/ui/notification')]);
}, 60_000);
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const shell = (key: string) => i18n.t(key, { ns: 'shell' });

async function visit(outage: boolean) {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  const setup = await freshAuth(null);
  const { ShellPage } = await import('../../src/layout/ShellPage');
  if (outage) setup.port.signinUrl.mockRejectedValue(new setup.auth.SignInServiceError());
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <ShellPage title="Stránka">
          <p>veřejný obsah</p>
        </ShellPage>
      </MemoryRouter>
    </I18nextProvider>,
  );
  await act(() => setup.client.restore());
  return setup;
}

describe('a page opened while signing in does not work', () => {
  it('says so and keeps its content', async () => {
    await visit(true);
    expect(screen.getByText(shell('signIn.unavailableNote')).closest('[role="status"]')).not.toBeNull();
    expect(screen.getByText('veřejný obsah')).toBeTruthy();
  });

  it('a press on "Přihlásit se" says at once that it is on its way, instead of that note', async () => {
    const setup = await visit(true);
    setup.port.signinUrl.mockImplementation(() => new Promise<string>(() => undefined));
    act(() => void setup.client.signInFromPage('/'));
    expect(screen.getByText(shell('signIn.redirecting')).closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText(shell('signIn.unavailableNote'))).toBeNull();
  });

  it('a visitor who is just signed out reads no such note', async () => {
    await visit(false);
    expect(screen.queryByText(shell('signIn.unavailableNote'))).toBeNull();
  });
});

describe('the page that is about the outage', () => {
  it('does not say it a second time', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const setup = await freshAuth(null);
    const { SignInUnavailable } = await import('../../src/auth/SignInUnavailable');
    setup.port.signinUrl.mockRejectedValue(new setup.auth.SignInServiceError());
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <SignInUnavailable />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await act(() => setup.client.restore());
    expect(screen.queryByText(shell('signIn.unavailableNote'))).toBeNull();
  });
});

describe('the page on the way to the sign-in', () => {
  it('does not say beside it that signing in does not work', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const setup = await freshAuth(null);
    const { AuthPending } = await import('../../src/auth/AuthPending');
    setup.port.signinUrl.mockRejectedValue(new setup.auth.SignInServiceError());
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <AuthPending text={shell('signIn.redirecting')} />
        </MemoryRouter>
      </I18nextProvider>,
    );
    await act(() => setup.client.restore());
    expect(screen.queryByText(shell('signIn.unavailableNote'))).toBeNull();
  });
});

describe('a protected page when the service has just not answered', () => {
  it('says so at once and does not leave for the sign-in again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const setup = await freshAuth(null);
    setup.port.completeSignin.mockRejectedValue(new setup.auth.SignInServiceError());
    const { RequireRole } = await import('../../src/auth/RequireRole');
    await setup.client.restore();
    setup.port.signinUrl.mockClear();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <RequireRole>
            <p>kvíz</p>
          </RequireRole>
        </MemoryRouter>
      </I18nextProvider>,
    );
    // A redirect asks for the port before the address: let it get that far.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
    expect(screen.getByRole('button', { name: shell('signIn.retry') })).toBeTruthy();
    expect(setup.port.signinUrl).not.toHaveBeenCalled();
    expect(setup.environment.navigate).not.toHaveBeenCalled();
    expect(setup.environment.replace).not.toHaveBeenCalled();
  });
});

describe('signing in again while signing in does not work', () => {
  async function expired(protectedPage: boolean) {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 401 })),
    );
    const setup = await freshAuth(tokensFor('alice', ['teacher']));
    // As the browser's: the window waits for its address.
    setup.environment.popupSignin.mockImplementation(async (url: string | Promise<string>) => url);
    const { SessionExpiredDialog } = await import('../../src/auth/SessionExpiredDialog');
    const { RequireRole } = await import('../../src/auth/RequireRole');
    await setup.client.restore();
    render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          {/* No role: any signed-in user, as the quiz player uses it. */}
          {protectedPage ? (
            <RequireRole>
              <p>kvíz</p>
            </RequireRole>
          ) : null}
          <SessionExpiredDialog />
        </MemoryRouter>
      </I18nextProvider>,
    );
    setup.port.signinUrl.mockRejectedValue(new setup.auth.SignInServiceError());
    await act(async () => {
      void setup.client.authFetch('/api/x');
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    return setup;
  }

  it('the dialog says that, not the advice about pop-up windows', async () => {
    await expired(false);
    fireEvent.click(await screen.findByRole('button', { name: shell('session.signInAgain') }));
    expect(await screen.findByText(shell('session.unavailable'))).toBeTruthy();
    expect(screen.queryByText(shell('session.failed'))).toBeNull();
  });

  it('a press on the notice while a sign-in is on its way does nothing', async () => {
    const setup = await expired(true);
    setup.port.signinUrl.mockResolvedValue('https://kc/auth?mode=popup');
    // The window stays on the login page.
    setup.environment.popupSignin.mockImplementation(() => new Promise<string>(() => undefined));
    fireEvent.click(await screen.findByRole('button', { name: shell('session.signInAgain') }));
    await act(async () => setup.client.dismissReauthentication());
    fireEvent.click(await screen.findByRole('button', { name: shell('session.signingIn') }));
    expect(setup.environment.popupSignin).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(shell('session.failed'))).toBeNull();
  });

  it('while the window is open both buttons say so, a press brings it to the front, and both learn the end', async () => {
    const setup = await expired(true);
    setup.port.signinUrl.mockResolvedValue('https://kc/auth?mode=popup&state=s');
    // The browser's own window handling.
    const { popupSignin } = await import('../../../../packages/auth/src/browser');
    setup.environment.popupSignin.mockImplementation(popupSignin);
    const popup = { closed: false, focus: vi.fn(), close: vi.fn(), location: { replace: vi.fn() } };
    vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);

    fireEvent.click(await screen.findByRole('button', { name: shell('session.signInAgain') }));
    const inDialog = await screen.findByRole('button', { name: shell('session.signingIn') });
    fireEvent.click(inDialog);
    expect(popup.focus).toHaveBeenCalledTimes(1);
    await act(async () => setup.client.dismissReauthentication());
    fireEvent.click(await screen.findByRole('button', { name: shell('session.signingIn') }));
    expect(popup.focus).toHaveBeenCalledTimes(2);
    expect(window.open).toHaveBeenCalledTimes(1);

    // Closed by the person: the notice says what became of the dialog's try.
    popup.closed = true;
    expect(await screen.findByText(shell('session.failed'), {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: shell('session.signInAgain') })).toBeTruthy();
  });

  it('a screen reader is told once that signing in is under way, in the dialog and in the notice', async () => {
    const setup = await expired(true);
    setup.port.signinUrl.mockResolvedValue('https://kc/auth?mode=popup');
    setup.environment.popupSignin.mockImplementation(() => new Promise<string>(() => undefined));
    const told = () => screen.getAllByRole('status').filter((el) => el.textContent === shell('session.signingIn'));
    const dialog = await screen.findByRole('alertdialog');
    // There, and empty, before there is anything to say.
    expect(within(dialog).getByRole('status').textContent).toBe('');
    fireEvent.click(within(dialog).getByRole('button', { name: shell('session.signInAgain') }));
    expect(within(dialog).getByRole('status').textContent).toBe(shell('session.signingIn'));

    await act(async () => setup.client.dismissReauthentication());
    const button = await screen.findByRole('button', { name: shell('session.signingIn') });
    expect(told()).toHaveLength(1);
    // The notice is an alert: its button's new name is not announced by it a second time.
    const alert = button.closest('[role="alert"]')!;
    expect(button.closest('[aria-live="off"]')).not.toBeNull();
    expect(alert.contains(told()[0]!)).toBe(false);
  });

  it('the notice too, on a page any signed-in user opens', async () => {
    const setup = await expired(true);
    await screen.findByRole('alertdialog');
    await act(async () => setup.client.dismissReauthentication());
    expect(screen.getByText('kvíz')).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: shell('session.signInAgain') }));
    expect(await screen.findByText(shell('session.unavailable'))).toBeTruthy();
  });
});
