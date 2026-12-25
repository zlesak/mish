// @vitest-environment jsdom
// #756: a page of the remote whose code takes long shows the shell's waiting content, which says so after a while
// and offers a reload (apps/shell/tests/layout/Waiting.test.tsx).
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createI18n, I18nextProvider } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import QuizzesApp from '../src/App';

vi.mock('../src/list/QuizList', () => new Promise(() => undefined));
vi.mock('../src/editor/QuizEditorPage', () => new Promise(() => undefined));
afterEach(cleanup);

it.each([
  ['/quizzes', 'quizzes:common.loading', 'quizzes:page.title'],
  ['/quizzes/new', 'shell:remote.loading', 'shell:nav.quizzes'],
])('%s waits with the content the shell hands over', async (path, label, title) => {
  const i18n = await createI18n({ namespaces: ['shell', 'quizzes'] });
  await fakeAuth(tokensFor('alice-sub', ['teacher'], 'alice')).restore();
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[path]}>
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
                  Waiting={({ label }) => <p role="status">shell: {label}</p>}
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
  expect(screen.getByRole('status').textContent).toBe(`shell: ${i18n.t(label)}`);
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(i18n.t(title));
});
