// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

let i18n: I18n;
const published = {
  id: 'q1',
  name: 'Kosti stehna',
  state: 'published',
  ownerId: 'alice-sub',
  timeLimit: 0,
  questionCount: 2,
  maxScore: 4,
  showCorrectAnswers: false,
  hasTextureQuestion: false,
  version: 5,
  questions: [],
  issues: [],
};
let quiz: Record<string, unknown> = published;
let attempts: unknown = { quizId: 'q1', attemptsUsed: 0, running: null };
const teachers = {
  elements: [
    { id: 'alice-sub', name: 'Alice Nováková', roles: ['teacher'], lastSeen: '2026-11-29T10:00:00Z' },
    { id: 'dana-sub', name: 'Dana Svobodová', roles: ['teacher'], lastSeen: '2026-11-29T10:00:00Z' },
  ],
  page: 0,
  size: 50,
  totalElements: 2,
  totalPages: 1,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
let refuse = false;
let conflict = false;
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const key = `${init?.method ?? 'GET'} ${url.pathname}`;
  if (key === 'GET /api/quizzes/q1') return json(quiz);
  if (key === 'GET /api/users')
    // users.yaml `q` maxLength 100 (apps/api queryText(100)): a longer one is refused.
    return (url.searchParams.get('q') ?? '').length > 100
      ? json({ type: 'x', title: 'x', status: 400, code: 'REQUEST_INVALID' }, 400)
      : json(teachers);
  if (key === 'GET /api/attempts') return json(attempts);
  if (key === 'PUT /api/quizzes/q1/owner' && conflict)
    return json({ type: 'x', title: 'x', status: 409, code: 'VERSION_CONFLICT', params: { currentVersion: 6 } }, 409);
  if (key === 'PUT /api/quizzes/q1/owner')
    return refuse
      ? json(
          {
            type: 'x',
            title: 'x',
            status: 422,
            code: 'VALIDATION_FAILED',
            errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }],
          },
          422,
        )
      : json({ ...quiz, ownerId: 'dana-sub', version: 6 });
  return json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
});
const puts = () => fetchSpy.mock.calls.filter(([, init]) => init?.method === 'PUT');

beforeAll(async () => {
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
  i18n = await loadI18n();
  await Promise.all([
    import('../../src/detail/QuizDetail'),
    import('@mish/ui/dialog'),
    import('@mish/ui/select-dialog'),
  ]);
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  refuse = false;
  conflict = false;
  quiz = published;
  attempts = { quizId: 'q1', attemptsUsed: 0, running: null };
});
const attemptReads = () =>
  fetchSpy.mock.calls.filter(([u]) => new URL(String(u), 'https://app').pathname === '/api/attempts');
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quizzes:${key}`, options);

async function pickDana(user: ReturnType<typeof userEvent.setup>) {
  render(remote(i18n, '/quizzes/q1'));
  await user.click(await screen.findByRole('button', { name: t('detail.owner.button') }));
  const picker = await screen.findByRole('dialog', { name: t('detail.owner.title', { name: 'Kosti stehna' }) });
  await user.click(await within(picker).findByRole('button', { name: /Dana Svobodová/ }));
  await user.click(within(picker).getByRole('button', { name: t('detail.owner.pick') }));
  return screen.findByRole('alertdialog', { name: t('detail.owner.confirm.title') });
}

describe('quiz detail for an admin without the teacher role (D2)', () => {
  it("manages someone else's quiz: unpublish, delete, change owner; no results link (teacher route)", async () => {
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('button', { name: t('detail.teacher.unpublish') })).toBeTruthy();
    expect(screen.getByRole('button', { name: t('detail.teacher.delete') })).toBeTruthy();
    expect(screen.getByRole('link', { name: t('detail.teacher.edit') })).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.teacher.results') })).toBeNull();
  });

  it('a published quiz: Spustit kvíz to the player and the used attempts (quiz.take, #382)', async () => {
    quiz = { ...published, maxAttempts: 2 };
    attempts = { quizId: 'q1', attemptsUsed: 1, maxAttempts: 2, running: null };
    render(remote(i18n, '/quizzes/q1'));
    const start = await screen.findByRole('link', { name: t('detail.start.button') });
    expect(start.getAttribute('href')).toBe('/quizzes/q1/attempt');
    expect(screen.getByText(new RegExp(t('detail.params.attemptsUsed', { used: 1, max: 2 })))).toBeTruthy();
    expect(screen.getByRole('button', { name: t('detail.owner.button') })).toBeTruthy();
  });

  it('a running attempt: Pokračovat', async () => {
    attempts = { quizId: 'q1', attemptsUsed: 1, running: { attemptId: 'a1', answeredCount: 0, questionCount: 2 } };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('link', { name: t('detail.start.resume') })).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
  });

  it('all attempts used: no start', async () => {
    quiz = { ...published, maxAttempts: 1 };
    attempts = { quizId: 'q1', attemptsUsed: 1, maxAttempts: 1, running: null };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.start.limitReached'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
  });

  it('a draft: no start and no attempt state', async () => {
    quiz = { ...published, state: 'draft' };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('button', { name: t('detail.teacher.publish') })).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    expect(attemptReads()).toEqual([]);
    // Nor a start block waiting for a state that is never asked for.
    expect(screen.queryByText(t('common.loading'))).toBeNull();
  });

  it('Změnit vlastníka: pick, confirm, request carries ownerId and version', async () => {
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    expect(
      within(confirm).getByText(t('detail.owner.confirm.text', { name: 'Kosti stehna', owner: 'Dana Svobodová' })),
    ).toBeTruthy();
    await user.click(within(confirm).getByRole('button', { name: t('detail.owner.confirm.button') }));
    await vi.waitFor(() => expect(puts()).toHaveLength(1));
    expect(JSON.parse(String(puts()[0]![1]!.body))).toEqual({ ownerId: 'dana-sub', version: 5 });
  });

  it('a version conflict (409) shows the problem and reloads the quiz, as publish and delete do', async () => {
    conflict = true;
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    const reads = () =>
      fetchSpy.mock.calls.filter(
        ([u, init]) =>
          (init?.method ?? 'GET') === 'GET' && new URL(String(u), 'https://app').pathname === '/api/quizzes/q1',
      );
    const before = reads().length;
    await user.click(within(confirm).getByRole('button', { name: t('detail.owner.confirm.button') }));
    await vi.waitFor(() => expect(reads().length).toBeGreaterThan(before), { timeout: 10_000 });
    expect(puts()).toHaveLength(1);
  });

  it('a non-teacher owner (422 OWNER_NOT_TEACHER) is refused with its own text', async () => {
    refuse = true;
    const user = userEvent.setup();
    const confirm = await pickDana(user);
    await user.click(within(confirm).getByRole('button', { name: t('detail.owner.confirm.button') }));
    expect(await within(confirm).findByText(t('detail.owner.notTeacher'))).toBeTruthy();
  });
});

describe('#415 the teacher search keeps within 100 characters', () => {
  it('a pasted text over 100 asks once for its whole words up to 100, silently; the box keeps it and teachers load', async () => {
    const user = userEvent.setup();
    // 89 + 1 + 14 = 104 characters; a hard cut at 100 would end inside the last word.
    const nineWords = Array.from({ length: 9 }, () => 'abcdefghi').join(' ');
    render(remote(i18n, '/quizzes/q1'));
    await user.click(await screen.findByRole('button', { name: t('detail.owner.button') }));
    const picker = await screen.findByRole('dialog', { name: t('detail.owner.title', { name: 'Kosti stehna' }) });
    fetchSpy.mockClear();
    const box = within(picker).getByRole<HTMLInputElement>('searchbox');
    await user.click(box);
    await user.paste(`${nineWords} abcdefghijklmn`);
    const sentQ = () =>
      fetchSpy.mock.calls
        .map(([u]) => new URL(String(u), 'https://app'))
        .filter((u) => u.pathname === '/api/users')
        .map((u) => u.searchParams.get('q') ?? '');
    await vi.waitFor(() => expect(sentQ()).toContain(nineWords));
    expect(sentQ().filter((q) => q === nineWords)).toHaveLength(1);
    expect(sentQ().every((q) => q.length <= 100)).toBe(true);
    expect(box.value).toBe(`${nineWords} abcdefghijklmn`);
    expect(await within(picker).findByRole('button', { name: /Dana Svobodová/ })).toBeTruthy();
    expect(screen.queryByText(i18n.t('common:searchNotice.shortened', { max: 100 }))).toBeNull();
  });
});
