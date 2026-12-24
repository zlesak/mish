// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, testQueryClient } from '../render';

let i18n: I18n;
const quiz = {
  id: 'q1',
  name: 'Kosti stehna',
  description: '<i>Popis</i> kvízu',
  state: 'published',
  ownerId: 'alice-sub',
  chapterId: 'c1',
  chapterName: 'Dolní končetina',
  timeLimit: 20,
  maxAttempts: 3,
  questionCount: 6,
  maxScore: 15,
  showCorrectAnswers: true,
  hasTextureQuestion: false,
  version: 4,
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const problem = { type: 'about:blank', title: 'x', status: 404, code: 'NOT_FOUND' };
let attempts: unknown = { quizId: 'q1', attemptsUsed: 1, maxAttempts: 3, running: null };
let results: unknown = { total: 0, page: 0, elements: [] };
const serveQuiz = async (input: RequestInfo | URL) => {
  const { pathname } = new URL(String(input), 'https://app');
  if (pathname === '/api/quizzes/q1/summary') return json(quiz);
  if (pathname === '/api/attempts') return json(attempts);
  if (pathname === '/api/results') return json(results);
  return json(problem, 404);
};
const fetchSpy = vi.fn(serveQuiz);
const paths = () => fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app').pathname);

beforeAll(async () => {
  i18n = await loadI18n();
  await import('../../src/detail/QuizDetail');
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockImplementation(serveQuiz);
  fetchSpy.mockClear();
});
const t = (key: string, options: Record<string, unknown> = {}) => i18n.t(`quizzes:${key}`, options);

describe('quiz detail for a student (#40)', () => {
  it('shows the parameters, the used attempts, the correct-answers setting and Spustit kvíz to the player', async () => {
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    // Plain text, never markup.
    expect(screen.getByText('<i>Popis</i> kvízu')).toBeTruthy();
    expect(screen.getByText(t('detail.params.timeLimitValue', { minutes: 20 }))).toBeTruthy();
    expect(await screen.findByText(new RegExp(t('detail.params.attemptsUsed', { used: 1, max: 3 })))).toBeTruthy();
    const dt = screen.getByText(t('detail.params.showCorrect'));
    expect(dt.nextElementSibling?.textContent).toBe(t('detail.params.yes'));
    const start = await screen.findByRole('link', { name: t('detail.start.button') });
    expect(start.getAttribute('href')).toBe('/quizzes/q1/attempt');
    expect(screen.getByRole('link', { name: 'Dolní končetina' }).getAttribute('href')).toBe('/chapters/c1');
    expect(await screen.findByText(t('detail.last.none'))).toBeTruthy();
    // The student never asks for the quiz with its questions (getQuiz is for teachers).
    expect(paths()).not.toContain('/api/quizzes/q1');
    // No teacher actions.
    expect(screen.queryByRole('button', { name: t('detail.teacher.publish') })).toBeNull();
    expect(screen.queryByRole('link', { name: t('detail.teacher.edit') })).toBeNull();
  });

  it('Spustit kvíz comes right after the description, before the parameters (#670)', async () => {
    render(remote(i18n, '/quizzes/q1'));
    const start = await screen.findByRole('link', { name: t('detail.start.button') });
    const follows = (a: Node, b: Node) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING;
    expect(follows(screen.getByText('<i>Popis</i> kvízu'), start)).toBeTruthy();
    expect(follows(start, screen.getByText(t('detail.params.timeLimit')))).toBeTruthy();
  });

  it('while the attempts are read, the place of the button and its note is held (#670)', async () => {
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const { pathname } = new URL(String(input), 'https://app');
      if (pathname === '/api/attempts') return new Promise<Response>(() => undefined);
      return serveQuiz(input);
    });
    render(remote(i18n, '/quizzes/q1'));
    const held = await screen.findByText(t('detail.start.hint', { minutes: 20 }));
    // The same shape as what usually comes, hidden from everybody, with the loading said over it.
    expect(held.closest('[aria-hidden="true"]')!.textContent).toBe(
      t('detail.start.button') + t('detail.start.hint', { minutes: 20 }),
    );
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    const box = held.closest<HTMLElement>('[aria-hidden="true"]')!.parentElement!;
    expect(within(box).getByRole('status').textContent).toBe(t('common.loading'));
  });

  it('a running attempt offers Pokračovat with its progress', async () => {
    attempts = {
      quizId: 'q1',
      attemptsUsed: 1,
      running: { attemptId: 'a1', answeredCount: 4, questionCount: 6 },
    };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('link', { name: t('detail.start.resume') })).toBeTruthy();
    expect(screen.getByText(t('detail.start.resumeInfo', { answered: 4, total: 6 }))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
  });

  it('all attempts used: no start, and the last result with a link', async () => {
    attempts = { quizId: 'q1', attemptsUsed: 3, maxAttempts: 3, running: null };
    results = {
      total: 1,
      page: 0,
      elements: [{ id: 'r1', quizId: 'q1', totalScore: 9, maxScore: 15, percentage: 60, completion: 'expired' }],
    };
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByText(t('detail.start.limitReached'))).toBeTruthy();
    expect(screen.queryByRole('link', { name: t('detail.start.button') })).toBeNull();
    const link = await screen.findByRole('link', { name: t('detail.last.link') });
    expect(link.getAttribute('href')).toBe('/quizzes/results/r1');
    expect(screen.getByText(new RegExp(t('detail.last.expired')))).toBeTruthy();
  });

  it('a draft or a deleted quiz (404 for a student, D7) is "Kvíz se nepodařilo načíst"', async () => {
    fetchSpy.mockImplementationOnce(async () => json(problem, 404));
    render(remote(i18n, '/quizzes/q1'));
    expect(await screen.findByRole('heading', { level: 1, name: t('detail.error.title') })).toBeTruthy();
    expect(screen.getByText(t('detail.error.missing'))).toBeTruthy();
    expect(screen.getByRole('link', { name: t('detail.backToList') }).getAttribute('href')).toBe('/quizzes');
  });
});

describe('#638: a quiz once said to be gone stays gone until a read succeeds', () => {
  const usual = fetchSpy.getMockImplementation()!;
  afterEach(() => void fetchSpy.mockImplementation(usual));
  const open = async () => {
    const client = testQueryClient();
    render(remote(i18n, '/quizzes/q1', client));
    await screen.findByRole('heading', { level: 1, name: 'Kosti stehna' });
    const read = () =>
      act(async () => {
        await client.refetchQueries();
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
    const answer = async (status: number) => {
      fetchSpy.mockImplementation(async (input) => {
        const { pathname } = new URL(String(input), 'https://app');
        if (pathname === '/api/quizzes/q1/summary')
          return status === 200 ? json(quiz) : json({ ...problem, status }, status);
        return usual(input);
      });
      await read();
    };
    return { answer, read };
  };

  it.each([403, 404])(
    '%s, then an outage: nothing of it comes back; a later successful read shows it',
    async (status) => {
      const { answer, read } = await open();
      await answer(status);
      expect(screen.queryByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeNull();
      await answer(503);
      await read();
      expect(screen.queryByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeNull();
      await answer(200);
      expect(screen.queryByRole('heading', { level: 1, name: 'Kosti stehna' })).toBeTruthy();
    },
  );
});
