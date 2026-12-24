// @vitest-environment jsdom
// #666: what the stylesheet keys on to draw nothing under a panel that waits for its answer.
import { render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { ProfilePage } from '../../src/profile/ProfilePage';

vi.mock('@mish/auth', async (original) => ({
  ...(await original<typeof import('@mish/auth')>()),
  useAuth: () => ({ user: { id: 'u', name: 'U', roles: ['student'] }, hasRole: (role: string) => role === 'student' }),
  authFetch: (url: string, init?: RequestInit) => fetch(url, init),
}));
vi.mock('../../src/layout/ShellPage', () => ({ ShellPage: ({ children }: { children: React.ReactNode }) => children }));

const answers: (() => void)[] = [];
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    () => new Promise<Response>((resolve) => answers.push(() => resolve(new Response('{}', { status: 500 })))),
  );
});
afterEach(() => vi.unstubAllGlobals());

it('marks a panel as waiting until it has its answer, an error too', async () => {
  const i18n = await createI18n({ namespaces: ['shell'] });
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <ProfilePage />
        </MemoryRouter>
      </I18nextProvider>
    </QueryClientProvider>,
  );
  const waiting = () => [...container.querySelectorAll('[data-pending]')].map((e) => e.closest('[id]')!.id);
  expect(waiting()).toEqual(['study', 'learning-data']);
  await waitFor(() => expect(answers).toHaveLength(2));
  answers.forEach((answer) => answer());
  await waitFor(() => expect(waiting()).toEqual([]));
});
