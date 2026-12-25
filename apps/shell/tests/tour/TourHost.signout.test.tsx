// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import type { AuthUser, UseAuth } from '@mish/auth';
import { createI18n, I18nextProvider, type I18n } from '@mish/i18n';
import { createStore } from '../../src/prefs/storage';
import { startTour, stopTour, tourRunning } from '../../src/tour/state';
import { TourGate } from '../../src/tour/TourGate';

// The session's user, switched by the test: signed in, then gone (signed out, or the session became a visitor's).
const signedIn: AuthUser = { id: 'alice-sub', name: 'Alice', roles: ['student', 'teacher'] };
const session = createStore<{ user: AuthUser | undefined }>(() => ({ user: signedIn }));
vi.mock('@mish/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@mish/auth')>()),
  useAuth: (): Partial<UseAuth> => ({
    user: useSyncExternalStore(session.subscribe, session.get, session.get).user,
  }),
}));

let i18n: I18n;
beforeAll(async () => {
  i18n = await createI18n({ namespaces: ['shell', 'landing', 'info', 'profile', 'study', 'tour'] });
  await import('@mish/ui/tour');
  Element.prototype.scrollIntoView = () => undefined;
});
afterEach(() => {
  cleanup();
  act(() => stopTour());
});

it('the guided tour ends when its user is gone (#456)', async () => {
  render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <main id="main-content" tabIndex={-1}>
          <div data-tour="nav">nav</div>
        </main>
        <TourGate />
      </MemoryRouter>
    </I18nextProvider>,
  );
  act(() => startTour());
  await screen.findByRole('dialog', { name: i18n.t('tour:steps.welcome.title', { ns: 'shell' }) });
  act(() => session.set({ user: undefined }));
  await waitFor(() => expect(tourRunning.get()).toBe(false));
  expect(screen.queryByRole('dialog')).toBeNull();
});
