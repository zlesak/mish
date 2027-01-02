// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, warmUp } from '../render';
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
      number: 1,
      questionText: 'Která kost je nejdelší?',
      type: 'SINGLE_CHOICE',
      resultCount: 6,
      correctShare: 0.5,
      unansweredShare: 0,
    },
    {
      questionId: 'k2',
      number: 2,
      questionText: 'Označte hlavici',
      type: 'TEXTURE_CLICK',
      resultCount: 4,
      correctShare: 0.25,
      unansweredShare: 0.5,
    },
  ],
};
let answer: Handler;
const groups = {
  elements: [
    { id: 'g1', name: '1. A' },
    { id: 'g2', name: '2. B' },
  ],
  total: 2,
  page: 0,
  size: 100,
};
const courses = { elements: [{ id: 'k1', name: 'Anatomie I' }], total: 1, page: 0, size: 100 };
let groupsAnswer: Handler = () => json(groups);
const { spy, requests } = fakeApi({
  '/api/results/overview': (url) => answer(url),
  '/api/groups': (url) => groupsAnswer(url),
  '/api/courses': () => json(courses),
  '/api/analytics/quizzes/q1/study-impact': () =>
    json({ quizId: 'q1', chapterId: 'c1', threshold: 0.8, readers: null, others: null }),
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:${key}`, values);

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', spy);
  answer = () => json(overview);
  await warmUp(i18n, '/quizzes/q1/results');
});
afterEach(() => {
  cleanup();
  spy.mockClear();
  answer = () => json(overview);
  groupsAnswer = () => json(groups);
});

describe('overview of a quiz', () => {
  it.each([1, 4])(
    'ASM-078: says above the numbers that those of %i student(s) may speak of a particular person',
    async (studentCount) => {
      answer = () => json({ ...overview, studentCount });
      render(remote(i18n, '/quizzes/q1/results'));
      const note = await screen.findByText(t('overview.fewStudents', { count: studentCount }));
      const numbers = screen.getByText(t('overview.summary.average'));
      expect(note.compareDocumentPosition(numbers) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    },
  );

  it('ASM-078: says nothing of the kind from five students on', async () => {
    answer = () => json({ ...overview, studentCount: 5 });
    render(remote(i18n, '/quizzes/q1/results'));
    await screen.findByRole('heading', { level: 1, name: t('overview.heading', { name: 'Kosti stehna' }) });
    expect(screen.queryByText(t('overview.fewStudents', { count: 5 }))).toBeNull();
  });

  it('#1058: counts the results handed in after the date, and says nothing of them when there are none', async () => {
    answer = () => json({ ...overview, lateCount: 3 });
    render(remote(i18n, '/quizzes/q1/results'));
    const label = await screen.findByText(t('overview.summary.late'));
    expect(label.parentElement!.textContent).toBe(`${t('overview.summary.late')}3`);
    cleanup();
    answer = () => json({ ...overview, lateCount: 0 });
    render(remote(i18n, '/quizzes/q1/results'));
    await screen.findByText(t('overview.summary.attempts'));
    expect(screen.queryByText(t('overview.summary.late'))).toBeNull();
  });

  it('shows attempts, students and the average, the distribution and the success of every question as tables', async () => {
    render(remote(i18n, '/quizzes/q1/results'));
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
      t('overview.distribution.range', { from: 60, to: 69 }),
    );
    // #1000: bands that do not share a bound.
    expect(within(bands[9]!).getByRole('rowheader').textContent).toBe(
      t('overview.distribution.range', { from: 90, to: 100 }),
    );

    const questions = screen.getByRole('table', { name: t('overview.questions.caption') });
    const second = within(questions)
      .getByText(/Označte hlavici/)
      .closest('tr')!;
    expect(within(second).getByText(t('overview.questions.types.TEXTURE_CLICK'))).toBeTruthy();
    expect(within(second).getByText(/25\s?%/)).toBeTruthy();
    expect(within(second).getByText(/50\s?%/)).toBeTruthy();
    expect(screen.getByRole('link', { name: t('overview.studentsLink') }).getAttribute('href')).toBe(
      '/quizzes/q1/results/students',
    );
  });

  it('a quiz nobody took has an empty state instead of empty tables', async () => {
    answer = () =>
      json({ ...overview, attemptCount: 0, studentCount: 0, averagePercentage: null, distribution: [], questions: [] });
    render(remote(i18n, '/quizzes/q1/results'));
    expect(await screen.findByText(t('overview.empty.title'))).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('another teacher (403) gets the load error without Zkusit znovu: asking again would not help', async () => {
    answer = () => problem(403, 'NOT_PERMITTED');
    render(remote(i18n, '/quizzes/q1/results'));
    expect(await screen.findByRole('heading', { level: 1, name: i18n.t('common:unavailable.title') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: t('common.retry') })).toBeNull();
  });

  // The page retries an outage twice with the query's backoff (1 s, 2 s) before it says so: waits on that state, not a race.
  it('an outage offers Zkusit znovu, which asks again', { timeout: 30_000 }, async () => {
    const user = userEvent.setup();
    answer = () => problem(503, 'SERVICE_UNAVAILABLE');
    render(remote(i18n, '/quizzes/q1/results'));
    const retry = await screen.findByRole('button', { name: t('common.retry') }, { timeout: 20_000 });
    answer = () => json(overview);
    await user.click(retry);
    expect(await screen.findByRole('table', { name: t('overview.distribution.caption') })).toBeTruthy();
  });

  describe('PV-5: narrowed to a group or a course (R87, AN-064)', () => {
    it('?group= and ?course= go to the overview as groupId / courseId, never to "Studium a výsledek" (whole quiz, R87 amendment); the link to the results keeps them', async () => {
      render(remote(i18n, '/quizzes/q1/results?group=g1&course=k1'));
      await screen.findByRole('table', { name: t('overview.distribution.caption') });
      const asked = requests('/api/results/overview')[0]!.searchParams;
      expect([asked.get('quizId'), asked.get('groupId'), asked.get('courseId')]).toEqual(['q1', 'g1', 'k1']);
      await vi.waitFor(() => expect(requests('/api/analytics/quizzes/q1/study-impact').length).toBeGreaterThan(0));
      const impact = requests('/api/analytics/quizzes/q1/study-impact')[0]!.searchParams;
      // ADR 0009 R87 amendment / ADR 0008 R77: a group the teacher composes would difference one student's reading out.
      expect([impact.has('groupId'), impact.has('courseId')]).toEqual([false, false]);
      expect(await screen.findByText(t('overview.study.wholeQuiz'))).toBeTruthy();
      expect(screen.getByRole('link', { name: t('overview.studentsLink') }).getAttribute('href')).toBe(
        '/quizzes/q1/results/students?group=g1&course=k1',
      );
      expect(await screen.findByText(t('overview.scope.note'))).toBeTruthy();
    });

    it('without a filter neither request carries groupId or courseId; the course list is the teacher’s own (mine)', async () => {
      render(remote(i18n, '/quizzes/q1/results'));
      await screen.findByRole('table', { name: t('overview.distribution.caption') });
      const asked = requests('/api/results/overview')[0]!.searchParams;
      expect([asked.has('groupId'), asked.has('courseId')]).toEqual([false, false]);
      // Without a filter the whole quiz is plain: no note about it.
      await vi.waitFor(() => expect(requests('/api/analytics/quizzes/q1/study-impact').length).toBeGreaterThan(0));
      expect(screen.queryByText(t('overview.study.wholeQuiz'))).toBeNull();
      await vi.waitFor(() => expect(requests('/api/courses').length).toBeGreaterThan(0));
      expect(requests('/api/courses')[0]!.searchParams.get('mine')).toBe('true');
    });

    it('choosing a group writes ?group= and asks again with groupId; "Všichni studenti" clears it', async () => {
      const user = userEvent.setup();
      render(remote(i18n, '/quizzes/q1/results'));
      await screen.findByRole('table', { name: t('overview.distribution.caption') });
      await user.click(await screen.findByRole('button', { name: new RegExp(t('results.filters.group')) }));
      await user.click(await screen.findByRole('option', { name: '2. B' }));
      expect(currentLocation()).toContain('group=g2');
      await vi.waitFor(() =>
        expect(requests('/api/results/overview').some((u) => u.searchParams.get('groupId') === 'g2')).toBe(true),
      );
      await user.click(await screen.findByRole('button', { name: t('overview.scope.clear') }));
      expect(currentLocation()).not.toContain('group=');
    });

    it('MINOR-5: a teacher with 150 groups can pick the 150th – the second page is asked only when there is one', async () => {
      const user = userEvent.setup();
      const named = (i: number) => ({ id: `g${i}`, name: `Skupina ${String(i).padStart(3, '0')}` });
      groupsAnswer = (url) => {
        const page = Number(url.searchParams.get('page') ?? '0');
        const all = Array.from({ length: 150 }, (_, i) => named(i + 1));
        return json({ elements: all.slice(page * 100, page * 100 + 100), total: 150, page, size: 100 });
      };
      render(remote(i18n, '/quizzes/q1/results'));
      await screen.findByRole('table', { name: t('overview.distribution.caption') });
      await vi.waitFor(() =>
        expect(requests('/api/groups').map((u) => u.searchParams.get('page'))).toEqual(
          expect.arrayContaining(['0', '1']),
        ),
      );
      await user.click(await screen.findByRole('button', { name: new RegExp(t('results.filters.group')) }));
      await user.click(await screen.findByRole('option', { name: 'Skupina 150' }));
      expect(currentLocation()).toContain('group=g150');
    });

    it('MINOR-5: with at most 100 groups only one page is asked', async () => {
      render(remote(i18n, '/quizzes/q1/results'));
      await screen.findByRole('table', { name: t('overview.distribution.caption') });
      await vi.waitFor(() => expect(requests('/api/groups').length).toBeGreaterThan(0));
      expect(requests('/api/groups').map((u) => u.searchParams.get('page'))).not.toContain('1');
    });

    it('a group whose students took nothing: its own empty state, the filter stays to be changed', async () => {
      answer = () =>
        json({
          ...overview,
          attemptCount: 0,
          studentCount: 0,
          averagePercentage: null,
          distribution: [],
          questions: [],
        });
      render(remote(i18n, '/quizzes/q1/results?group=g1'));
      expect(await screen.findByText(t('overview.scopeEmpty.title'))).toBeTruthy();
      expect(screen.queryByText(t('overview.empty.title'))).toBeNull();
      expect(await screen.findByRole('button', { name: new RegExp(t('results.filters.group')) })).toBeTruthy();
    });

    it('another teacher’s group (404) or course (403): "cannot be used", one press clears the filter', async () => {
      const user = userEvent.setup();
      answer = (url) => (url.searchParams.has('groupId') ? problem(404, 'NOT_FOUND') : json(overview));
      render(remote(i18n, '/quizzes/q1/results?group=cizi'));
      expect(await screen.findByText(t('results.scopeGone.title'))).toBeTruthy();
      expect(screen.queryByText(t('overview.error'))).toBeNull();
      await user.click(screen.getByRole('button', { name: t('results.scopeGone.clear') }));
      expect(await screen.findByRole('table', { name: t('overview.distribution.caption') })).toBeTruthy();
      expect(currentLocation()).not.toContain('group=');
    });

    it('the quiz itself refused (403) or gone (404) with a filter: the normal error, not "cannot be used" (MINOR-4)', async () => {
      for (const [status, code] of [
        [403, 'NOT_PERMITTED'],
        [404, 'NOT_FOUND'],
      ] as const) {
        answer = () => problem(status, code);
        render(remote(i18n, '/quizzes/q1/results?group=g1'));
        expect(await screen.findByText(i18n.t('common:unavailable.title')), String(status)).toBeTruthy();
        expect(screen.queryByText(t('results.scopeGone.title')), String(status)).toBeNull();
        // It asked once more without the filter to tell the two apart.
        expect(requests('/api/results/overview').some((u) => !u.searchParams.has('groupId'))).toBe(true);
        cleanup();
        spy.mockClear();
      }
    });
  });
});
