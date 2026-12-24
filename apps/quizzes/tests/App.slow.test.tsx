// @vitest-environment jsdom
// #756: a page of the remote whose code takes long says so and offers a reload, as the shell does for the remote itself.
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import QuizzesApp from '../src/App';

vi.mock('../src/list/QuizList', () => new Promise(() => undefined));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('offers a reload after a while', async () => {
  const i18n = await createI18n({ namespaces: ['quizzes'] });
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  vi.useFakeTimers();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/quizzes']}>
          <Routes>
            <Route
              path="/quizzes/*"
              element={
                <QuizzesApp
                  basePath="/quizzes"
                  Page={({ title, children }) => (
                    <main>
                      <h1>{title}</h1>
                      {children}
                    </main>
                  )}
                  NotFound={() => null}
                  RequireRole={({ children }) => <>{children}</>}
                  events={{ emit: () => undefined, on: () => () => undefined }}
                />
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const region = screen.getByRole('status');
  expect(screen.queryByRole('button')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(region.textContent).toBe(i18n.t('common:lazySlow'));
  expect(region.closest('[aria-busy="true"]')).toBeNull();
  expect(screen.getByRole('button', { name: i18n.t('common:lazyFailed.retry') })).toBeDefined();
});
