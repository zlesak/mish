// @vitest-environment jsdom
// The editor says beforehand that students have handed in (#1059, QZ-060): how many attempts, and what a change of a
// question does to the results. Quiet: no dialog, nothing at all without an attempt or without an answer of the API.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, problem, type Handler } from '../results/fakeResultsApi';

const quiz = {
  id: 'q1',
  version: 1,
  ownerId: 'alice-sub',
  name: 'Kosti stehna',
  description: '',
  state: 'published',
  chapterId: null,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: true,
  passPercent: 60,
  questions: [
    {
      questionId: 'k1',
      type: 'OPEN_TEXT',
      questionText: 'Nejdelší kost?',
      points: 1,
      key: { acceptableAnswers: ['femur'], exactMatch: false },
    },
  ],
};
let overview: Handler;
const { spy, requests } = fakeApi({
  '/api/quizzes/q1/with-answers': () => json(quiz),
  '/api/results/overview': (url) => overview(url),
});

let i18n: I18n;
const title = (count: number) => i18n.t('quiz-editor:handedIn.title', { count });
beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', spy);
  overview = () => json({ attemptCount: 0 });
  await warmUp(i18n, '/quizzes/q1/edit');
});
afterEach(() => {
  cleanup();
  spy.mockClear();
});

const open = async () => {
  render(remote(i18n, '/quizzes/q1/edit'));
  await screen.findByRole('heading', { level: 1, name: i18n.t('quiz-editor:edit.title') });
  await waitFor(() => expect(requests('/api/results/overview').length).toBe(1));
};

describe('handed-in attempts in the quiz editor', () => {
  it('says how many attempts students have handed in and what a change of a question does', async () => {
    overview = () => json({ attemptCount: 3 });
    await open();
    expect(await screen.findByText(title(3))).toBeTruthy();
    expect(screen.getByText(i18n.t('quiz-editor:handedIn.text'))).toBeTruthy();
    expect(requests('/api/results/overview')[0]!.searchParams.get('quizId')).toBe('q1');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it.each([
    ['nobody has handed in', () => json({ attemptCount: 0 })],
    ['the number cannot be read', () => problem(403, 'FORBIDDEN')],
  ])('says nothing when %s', async (_when, answer) => {
    overview = answer;
    await open();
    expect(screen.queryByText(i18n.t('quiz-editor:handedIn.text'))).toBeNull();
  });
});
