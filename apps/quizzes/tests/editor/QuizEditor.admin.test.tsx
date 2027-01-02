// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

// An admin has no teacher role (D2) and edits any quiz (D1); the key is shown to them like to the owner. One persona per
// file: @mish/auth is configured once per module graph.
const quiz = {
  id: 'q1',
  name: 'Cizí kvíz',
  description: 'Popis',
  chapterId: null,
  timeLimit: 0,
  maxAttempts: 2,
  showCorrectAnswers: true,
  state: 'published',
  version: 7,
  ownerId: 'alice-sub',
  questions: [
    {
      questionId: 'k1',
      type: 'OPEN_TEXT',
      questionText: 'Jak?',
      points: 3,
      key: { type: 'OPEN_TEXT', acceptableAnswers: ['KANAREK-1'], exactMatch: false },
    },
  ],
  issues: [],
};
const writes: { method: string; path: string; body: unknown }[] = [];
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let i18n: I18n;
const t = (key: string) => i18n.t(`quiz-editor:${key}`);

beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['admin'], 'Carol')).restore();
  i18n = await loadI18n();
  await Promise.all([import('../../src/editor/QuizEditorPage'), import('@mish/ui/select-dialog')]);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://app');
      const method = init?.method ?? 'GET';
      if (method !== 'GET') writes.push({ method, path: url.pathname, body: JSON.parse(String(init?.body)) });
      if (url.pathname === '/api/quizzes/q1/with-answers') return json(quiz);
      if (url.pathname === '/api/quizzes/q1' && method === 'PUT') return json({ ...quiz, version: 8 });
      if (url.pathname === '/api/chapters') return json({ elements: [], page: 0, size: 100, total: 0 });
      return json({ type: 'about:blank', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
    }),
  );
}, 60_000);
afterEach(() => cleanup());

describe('admin', () => {
  it("D1: edits another teacher's published quiz; the key is shown and saving sends the version", async () => {
    window.localStorage.setItem('mish.quizzes.editorWhole', '1');
    render(remote(i18n, '/quizzes/q1/edit'));
    const u = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: t('edit.title') });
    expect(
      (await screen.findByRole<HTMLInputElement>('textbox', { name: i18n.t('quiz-editor:open.answer', { n: 1 }) }))
        .value,
    ).toBe('KANAREK-1');
    expect(screen.getByRole('checkbox', { name: i18n.t('quiz-editor:basics.show.label') })).toHaveProperty(
      'checked',
      true,
    );
    await u.type(screen.getByRole('textbox', { name: new RegExp(`^${t('basics.name')}`) }), '!');
    await u.click(screen.getByRole('button', { name: t('bar.savePublished') }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({
      method: 'PUT',
      path: '/api/quizzes/q1',
      body: { name: 'Cizí kvíz!', version: 7, maxAttempts: 2 },
    });
    expect(writes.some((w) => w.path.endsWith('/publish'))).toBe(false);
    await waitFor(() => expect(currentLocation()).toBe('/quizzes/q1'));
  });

  it('QZ-091: is offered every chapter, without the sentence about only their own', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/q1/edit'));
    await user.click(await screen.findByRole('button', { name: new RegExp(`^${t('basics.chapter')}`) }));
    const dialog = await screen.findByRole('dialog', { name: t('chapterPicker.title') });
    await within(dialog).findByRole('button', { name: t('basics.chapterNone') });
    expect(within(dialog).queryByText(t('chapterPicker.onlyOwn'))).toBeNull();
  });
});
