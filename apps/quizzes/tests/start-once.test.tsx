// @vitest-environment jsdom
// A second press on "Spustit kvíz" or "Zkusit znovu" before the next page is up leaves no second entry in the history
// (#716). Under the shell's router, whose history is the browser's own.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from './auth';
import { browserRemote, loadI18n } from './render';
import { fakeApi, json, result } from './player/fakeApi';

let i18n: I18n;

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'Bart')).restore();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function pressTwice(name: string): Promise<void> {
  const link = await screen.findByRole('link', { name });
  const entries = window.history.length;
  // Both presses come before the router renders the next page, as with a double click or a held Enter.
  act(() => {
    fireEvent.click(link);
    fireEvent.click(link);
  });
  expect(window.location.pathname).toBe('/quizzes/quiz1/attempt');
  expect(window.history.length).toBe(entries + 1);
}

describe('a double press on a start button', () => {
  it('"Spustit kvíz" in the detail', async () => {
    const quiz = { id: 'quiz1', name: 'Kosti', state: 'published', timeLimit: 0, maxAttempts: null, questionCount: 1 };
    vi.stubGlobal(
      'fetch',
      fakeApi({
        'GET /api/quizzes/quiz1/summary': () => json(quiz),
        'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 0, maxAttempts: null, running: null }),
        'GET /api/results': () => json({ total: 0, page: 0, elements: [] }),
      }).api,
    );
    render(browserRemote(i18n, '/quizzes/quiz1'));
    await pressTwice(i18n.t('quizzes:detail.start.button'));
  });

  it('"Pokračovat v kvízu" in the detail', async () => {
    const quiz = { id: 'quiz1', name: 'Kosti', state: 'published', timeLimit: 0, maxAttempts: null, questionCount: 1 };
    const running = { attemptId: 'a1', answeredCount: 0, questionCount: 1 };
    vi.stubGlobal(
      'fetch',
      fakeApi({
        'GET /api/quizzes/quiz1/summary': () => json(quiz),
        'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 1, maxAttempts: null, running }),
        'GET /api/results': () => json({ total: 0, page: 0, elements: [] }),
      }).api,
    );
    render(browserRemote(i18n, '/quizzes/quiz1'));
    await pressTwice(i18n.t('quizzes:detail.start.resume'));
  });

  it('"Zkusit znovu" in the result', async () => {
    const quiz = { id: 'quiz1', name: 'Kosti', state: 'published', maxAttempts: null };
    vi.stubGlobal(
      'fetch',
      fakeApi({
        'GET /api/results/r1': () => json(result({ quizId: 'quiz1' })),
        'GET /api/quizzes/quiz1/summary': () => json(quiz),
        'GET /api/attempts': () => json({ quizId: 'quiz1', attemptsUsed: 1, maxAttempts: null, running: null }),
      }).api,
    );
    render(browserRemote(i18n, '/quizzes/results/r1'));
    await pressTwice(i18n.t('quiz-player:result.tryAgain'));
  });
});
