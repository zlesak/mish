// @vitest-environment jsdom
// The course editor as dana, a teacher who is also an admin: creating a course keeps its form, as for a teacher
// (Courses.test.tsx), although an admin passes the guard of the edit page without the teacher role.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { currentLocation, loadI18n, remote } from './render';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let release: () => void;
const gate = new Promise<void>((resolve) => (release = resolve));
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  if (init?.method === 'POST' && url.pathname === '/api/courses') {
    await gate;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    return json(
      { ...body, id: 'NEW', state: 'draft', version: 1, ownerIds: ['dana-sub'], chapterIds: [], chapters: [] },
      201,
    );
  }
  return json({ type: 'about:blank', title: 'nf', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
const t = (key: string) => i18n.t(`courses:${key}`);
beforeAll(async () => {
  await fakeAuth(tokensFor('dana-sub', ['student', 'teacher', 'admin'], 'dana')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => cleanup());

describe('a teacher who is also an admin', () => {
  it('keeps the form and what is typed in it when the course is created', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/courses/new'));
    const name = await screen.findByLabelText<HTMLInputElement>(new RegExp(t('editor.name')));
    await user.type(name, 'Hlava');
    await user.click(screen.getByRole('button', { name: t('editor.saveDraft') }));
    await user.type(name, ' 2');
    await act(async () => release());
    await screen.findByRole('button', { name: t('editor.saveDraft') });
    await waitFor(() => expect(currentLocation()).toBe('/courses/NEW/edit'));
    expect(screen.getByLabelText(new RegExp(t('editor.name')))).toBe(name);
    expect(name.value).toBe('Hlava 2');
  });
});
