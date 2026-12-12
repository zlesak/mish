// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote, warmUp } from '../test/render';
import { fakeApi, json, problem, type Handler } from '../results/fakeResultsApi';

// The teacher's overview of one quiz (#56, R49, ASM-060): numbers from the API's overview, as tables.
const band = (from: number, count: number) => ({ fromPercent: from, toPercent: from + 10, count });
const overview = {
  quizId: 'q1',
  quizName: 'Kosti stehna',
  attemptCount: 6,
  studentCount: 4,
  averagePercentage: 62.5,
  distribution: Array.from({ length: 10 }, (_, i) => band(i * 10, i === 6 ? 3 : i === 9 ? 1 : 0)),
  questions: [
    {
      questionId: 'k1',
      questionText: 'Která kost je nejdelší?',
      type: 'SINGLE_CHOICE',
      resultCount: 6,
      correctShare: 0.5,
      unansweredShare: 0,
    },
    {
      questionId: 'k2',
      questionText: 'Označte hlavici',
      type: 'TEXTURE_CLICK',
      resultCount: 4,
      correctShare: 0.25,
      unansweredShare: 0.5,
    },
  ],
};
let answer: Handler;
const { spy, requests } = fakeApi({ '/api/results/overview': (url) => answer(url) });

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:${key}`, values);

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', spy);
  answer = () => json(overview);
  await warmUp(i18n, '/quizzes/q1/vysledky');
});
afterEach(() => {
  cleanup();
  spy.mockClear();
  answer = () => json(overview);
});

describe('overview of a quiz', () => {
  it('shows attempts, students and the average, the distribution and the success of every question as tables', async () => {
    render(remote(i18n, '/quizzes/q1/vysledky'));
    expect(
      await screen.findByRole('heading', { level: 1, name: t('overview.heading', { name: 'Kosti stehna' }) }),
    ).toBeTruthy();
    expect(requests('/api/results/overview')[0]!.searchParams.get('quizId')).toBe('q1');
    const summary = screen.getByText(t('overview.summary.attempts')).closest('dl')!;
    expect(within(summary).getByText('6')).toBeTruthy();
    expect(within(summary).getByText('4')).toBeTruthy();
    expect(within(summary).getByText(/63\s?%|62\s?%/)).toBeTruthy();

    const distribution = screen.getByRole('table', { name: t('overview.distribution.caption') });
    // the 320 px overflow (AN-5 axe run): the table scrolls inside its own wrapper, not the page; #320: the wrapper is a
    // region named by the caption that the keyboard reaches, so a keyboard user can scroll it
    const scrollable = (caption: string) => {
      const region = screen.getByRole('region', { name: caption });
      expect(region.tabIndex).toBe(0);
      expect(region.contains(screen.getByRole('table', { name: caption }))).toBe(true);
    };
    scrollable(t('overview.distribution.caption'));
    scrollable(t('overview.questions.caption'));
    const bands = within(distribution).getAllByRole('row').slice(1);
    expect(bands).toHaveLength(10);
    expect(within(bands[6]!).getByText('3')).toBeTruthy();
    expect(within(bands[6]!).getByRole('rowheader').textContent).toBe(
      t('overview.distribution.range', { from: 60, to: 70 }),
    );

    const questions = screen.getByRole('table', { name: t('overview.questions.caption') });
    const second = within(questions)
      .getByText(/Označte hlavici/)
      .closest('tr')!;
    expect(within(second).getByText(t('overview.questions.types.TEXTURE_CLICK'))).toBeTruthy();
    expect(within(second).getByText(/25\s?%/)).toBeTruthy();
    expect(within(second).getByText(/50\s?%/)).toBeTruthy();
    expect(screen.getByRole('link', { name: t('overview.studentsLink') }).getAttribute('href')).toBe(
      '/quizzes/vysledky?kviz=q1',
    );
  });

  it('a quiz nobody took has an empty state instead of empty tables', async () => {
    answer = () =>
      json({ ...overview, attemptCount: 0, studentCount: 0, averagePercentage: null, distribution: [], questions: [] });
    render(remote(i18n, '/quizzes/q1/vysledky'));
    expect(await screen.findByText(t('overview.empty.title'))).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('another teacher (403) gets the load error without Zkusit znovu: asking again would not help', async () => {
    answer = () => problem(403, 'NOT_PERMITTED');
    render(remote(i18n, '/quizzes/q1/vysledky'));
    expect(await screen.findByText(t('overview.error'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('common.retry') })).toBeNull();
    expect(screen.getByRole('heading', { level: 1, name: t('overview.title') })).toBeTruthy();
  });

  // The page retries an outage twice with the query's backoff (1 s, 2 s) before it says so: waits on that state, not a race.
  it('an outage offers Zkusit znovu, which asks again', { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    answer = () => problem(503, 'SERVICE_UNAVAILABLE');
    render(remote(i18n, '/quizzes/q1/vysledky'));
    const retry = await screen.findByRole('button', { name: t('common.retry') }, { timeout: 20_000 });
    answer = () => json(overview);
    await user.click(retry);
    expect(await screen.findByRole('table', { name: t('overview.distribution.caption') })).toBeTruthy();
  });
});
