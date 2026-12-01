// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

let i18n: I18n;
const quiz = {
  id: 'q1',
  name: 'Kosti stehna',
  state: 'published',
  ownerId: 'alice-sub',
  chapterId: null,
  timeLimit: 0,
  questionCount: 6,
  maxScore: 15,
  showCorrectAnswers: false,
  hasTextureQuestion: false,
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const path = new URL(String(input), 'https://app').pathname;
  if (path === '/api/results')
    return json({ total: 1, page: 0, elements: [{ quizId: 'q1', percentage: 86.4, id: 'r1' }] });
  return json({ total: 1, page: 0, elements: [quiz] });
});
const listCalls = () =>
  fetchSpy.mock.calls.map(([url]) => new URL(String(url), 'https://app')).filter((u) => u.pathname === '/api/quizzes');

beforeAll(async () => {
  i18n = await loadI18n();
  await import('./QuizList');
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('quizzes listing for a student', () => {
  it('has no scope switch, no create button, no state badge, and shows the last result', async () => {
    render(remote(i18n, '/quizzes?rozsah=mine&stav=draft'));
    const link = await screen.findByRole('link', { name: 'Kosti stehna' });
    const row = link.closest('li')!;
    expect(await within(row).findByText(/Naposledy 86\s?%/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: i18n.t('quizzes:list.create') })).toBeNull();
    expect(screen.queryByText(i18n.t('quizzes:list.filters.scope.mineDrafts'))).toBeNull();
    expect(within(row).queryByText(i18n.t('quizzes:list.state.published'))).toBeNull();
    expect(within(row).queryByRole('link', { name: i18n.t('quizzes:list.edit') })).toBeNull();
    // Teacher-only parameters from a shared link are never sent (D7).
    const p = listCalls().at(-1)!.searchParams;
    expect([p.get('state'), p.get('ownerId')]).toEqual([null, null]);
  });

  it('an empty listing says the student text', async () => {
    fetchSpy.mockImplementationOnce(async () => json({ total: 0, page: 0, elements: [] }));
    render(remote(i18n, '/quizzes'));
    expect(await screen.findByText(i18n.t('quizzes:list.empty.student'))).toBeTruthy();
  });
});
