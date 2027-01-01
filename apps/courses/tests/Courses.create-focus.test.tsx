// @vitest-environment jsdom
// Creating a course in a browser router, as under the shell: the address changes to the edit page with the navigation
// state that tells the shell to leave the focus where it is, and the field the author types in stays mounted.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nextProvider, type I18n } from '@mish/i18n';
import CoursesApp from '../src/App';
import { fakeAuth, tokensFor } from './auth';
import { events, loadI18n, NotFound, Page, RequireRole, testQueryClient } from './render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let release: () => void;
let gate: Promise<void>;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if (init?.method === 'POST' && url.pathname === '/api/courses') {
    await gate;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    return json(
      { ...body, id: 'NEW', state: 'draft', version: 1, ownerIds: ['alice-sub'], chapterIds: [], chapters: [] },
      201,
    );
  }
  return json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
const t = (key: string) => i18n.t(`courses:${key}`);
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
beforeEach(() => {
  gate = new Promise<void>((resolve) => (release = resolve));
  window.history.replaceState(null, '', '/courses/new');
});
afterEach(() => cleanup());

async function open() {
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={testQueryClient()}>
        <BrowserRouter>
          <Routes>
            <Route
              path="/courses/*"
              element={
                <CoursesApp
                  basePath="/courses"
                  Page={Page}
                  NotFound={NotFound}
                  RequireRole={RequireRole}
                  events={events}
                />
              }
            />
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    </I18nextProvider>,
  );
  const user = userEvent.setup();
  const name = await screen.findByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
  await user.type(name, 'Hlava');
  return { user, name };
}
const created = async () => {
  await act(async () => release());
  await screen.findByRole('button', { name: t('editor.saveDraft') });
  await waitFor(() => expect(window.location.pathname).toBe('/courses/NEW/edit'));
};

describe('the address a created course takes', () => {
  it('is the edit page, keeps the focus, and leaves the typed field in place', async () => {
    const { user, name } = await open();
    await user.keyboard('{Enter}');
    await user.keyboard(' a k');
    await created();
    expect((window.history.state as { usr: unknown }).usr).toEqual({ keepFocus: true, keepScroll: true });
    expect(screen.getByLabelText(new RegExp(t('editor.name')))).toBe(name);
    expect(document.activeElement).toBe(name);
    await user.keyboard('rk');
    expect(name.value).toBe('Hlava a krk');
  });
});
