// @vitest-environment jsdom
// The table of a quiz's students (#1000): the server groups, searches, sorts and pages; a row opens to its attempts.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, warmUp } from '../render';
import { fakeApi, json, page, result } from '../results/fakeResultsApi';

const attempt = (id: string, percentage: number, attemptNumber: number) => ({
  id,
  attemptNumber,
  completion: 'submitted',
  totalScore: percentage,
  maxScore: 100,
  percentage,
  created: '2026-11-26T21:01:00Z',
});
const student = {
  userId: 'bart-sub',
  userName: 'Bart Student',
  attemptCount: 2,
  // #1021: limits other than 60, so the words come from the limit of each attempt.
  last: { ...attempt('r2', 40, 2), passPercent: 30 },
  best: { ...attempt('r1', 66, 1), passPercent: 80 },
};
const { spy, requests } = fakeApi({
  '/api/results/students': (url) => json(url.searchParams.get('studentName') === 'nikdo' ? page([]) : page([student])),
  '/api/results': () => json(page([result({ id: 'r2', percentage: 40, attemptNumber: 2 }), result()])),
  '/api/quizzes': () => json(page([])),
  '/api/groups': () => json(page([])),
  '/api/courses': () => json(page([])),
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:${key}`, values);
const PATH = '/quizzes/q1/results/students';

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', spy);
  await warmUp(i18n, PATH);
});
afterEach(() => {
  cleanup();
  spy.mockClear();
});

describe('students of a quiz (#1000)', () => {
  it('one row a student with the last and the best result in a word and the count; the row opens its attempts', async () => {
    const user = userEvent.setup();
    render(remote(i18n, PATH));
    const toggle = await screen.findByRole('button', { name: 'Bart Student' });
    const row = toggle.closest('tr')!;
    expect(within(row).getByText('40 %')).toBeTruthy();
    expect(within(row).getByText('66 %')).toBeTruthy();
    expect(within(row).getByText(t('results.grade.failed'))).toBeTruthy();
    expect(within(row).getByText(t('results.grade.passed'))).toBeTruthy();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(requests('/api/results')).toHaveLength(0);
    await user.click(toggle);
    const list = await screen.findByRole('list', { name: t('students.attemptList', { name: 'Bart Student' }) });
    expect(
      within(list)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['/quizzes/results/r2', '/quizzes/results/r1']);
    const asked = requests('/api/results')[0]!.searchParams;
    expect([asked.get('quizId'), asked.get('userId'), asked.get('learnersOnly')]).toEqual(['q1', 'bart-sub', 'true']);
  });

  it('#1058: marks the attempt handed in after the date of the quiz, and only that one', async () => {
    const base = spy.getMockImplementation()!;
    spy.mockImplementation(async (input: RequestInfo | URL) =>
      String(input).includes('/api/results/students')
        ? json(page([{ ...student, last: { ...student.last, missedDueAt: '2026-11-20T10:00:00.000Z' } }]))
        : base(input),
    );
    render(remote(i18n, PATH));
    const row = (await screen.findByRole('button', { name: 'Bart Student' })).closest('tr')!;
    expect(within(row).getAllByText(t('results.meta.late'))).toHaveLength(1);
    spy.mockImplementation(base);
  });

  it('the name and the order go to the server', async () => {
    render(remote(i18n, `${PATH}?q=nikdo&sort=bestPercentage`));
    expect(await screen.findByText(t('students.noMatch.title'))).toBeTruthy();
    await waitFor(() => expect(requests('/api/results/students').length).toBeGreaterThan(0));
    const asked = requests('/api/results/students')[0]!.searchParams;
    expect(Object.fromEntries(asked)).toMatchObject({
      quizId: 'q1',
      studentName: 'nikdo',
      sortBy: 'bestPercentage',
      sortDir: 'desc',
    });
  });
});
