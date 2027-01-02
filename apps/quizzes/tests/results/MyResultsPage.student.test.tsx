// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, shellQueryClient, warmUp } from '../render';
import { fakeApi, json, page, problem, result } from './fakeResultsApi';

// "Moje výsledky" of a student (#61, #91): one persona per file (@mish/auth is configured once per module graph).
let listing: () => Response;
const { spy, requests } = fakeApi({ '/api/results': () => listing() });

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:${key}`, values);

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  vi.stubGlobal('fetch', spy);
  // The panel's lazy fields, loaded once so the tests' waits measure the page.
  await import('../../src/results/FilterFields');
  listing = () => json(page([result()]));
  await warmUp(i18n, '/quizzes/results');
});
afterEach(() => {
  cleanup();
  spy.mockClear();
  listing = () => json(page([result()]));
});

const rows = () => screen.getAllByRole('listitem').filter((li) => li.querySelector('h2'));

describe('Moje výsledky of a student', () => {
  it('lists the results newest first with the quiz name, a verbal grade, score, chapter and date; no Student column', async () => {
    listing = () =>
      json(
        page([
          result(),
          result({
            id: 'r2',
            name: 'Pánev',
            totalScore: 12,
            maxScore: 12,
            percentage: 100,
            chapterName: null,
            chapterId: null,
          }),
          result({
            id: 'r3',
            percentage: 79.6,
            totalScore: 199,
            maxScore: 250,
            passPercent: 80,
            completion: 'expired',
          }),
        ]),
      );
    render(remote(i18n, '/quizzes/results'));
    expect(await screen.findByRole('heading', { level: 1, name: t('results.title') })).toBeTruthy();
    await screen.findByRole('link', { name: 'Pánev' });
    const [first, second, third] = rows();
    expect(within(first!).getByText(t('results.grade.passed'))).toBeTruthy();
    expect(within(first!).getByText(t('results.meta.scoreValue', { score: 9, max: 15 }))).toBeTruthy();
    expect(within(first!).getByText('Dolní končetina')).toBeTruthy();
    expect(within(second!).getByText(t('results.grade.excellent'))).toBeTruthy();
    expect(within(second!).getByText(t('results.meta.noChapter'))).toBeTruthy();
    expect(within(third!).getByText(t('results.grade.failed'))).toBeTruthy();
    expect(within(third!).getByText(/^79\s?%$/)).toBeTruthy();
    expect(within(third!).getByText(t('results.meta.expired'))).toBeTruthy();
    expect(screen.queryByText(t('results.meta.student'))).toBeNull();
    // The row opens the result on its own address (M3-9's page).
    expect(
      within(first!)
        .getAllByRole('link', { name: /Kosti stehna|Otevřít/ })[0]!
        .getAttribute('href'),
    ).toBe('/quizzes/results/r1');
    expect(requests('/api/results')[0]!.searchParams.get('sortBy')).toBe('created');
    expect(requests('/api/results')[0]!.searchParams.get('sortDir')).toBe('desc');
  });

  it('#1058: marks the result handed in after the date, and no other', async () => {
    listing = () => json(page([result({ missedDueAt: '2026-11-20T12:00:00Z' }), result({ id: 'r2', name: 'Pánev' })]));
    render(remote(i18n, '/quizzes/results'));
    await screen.findByRole('link', { name: 'Pánev' });
    const [late, inTime] = rows();
    expect(within(late!).getByText(t('results.meta.late'))).toBeTruthy();
    expect(within(inTime!).queryByText(t('results.meta.late'))).toBeNull();
  });

  it('a student asks for no teacher criteria: ?student, ?group, ?course and sorting by student in a shared link are ignored', async () => {
    render(remote(i18n, '/quizzes/results?student=alice-sub&sort=userName&group=g1&course=k1'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    const asked = requests('/api/results')[0]!.searchParams;
    expect(asked.has('userId')).toBe(false);
    // PV-5: a student has no group / course filter (the API would answer 403).
    expect([asked.has('groupId'), asked.has('courseId')]).toEqual([false, false]);
    expect(screen.queryByText(t('results.filters.chip.group', { name: 'g1' }))).toBeNull();
    expect(asked.get('sortBy')).toBe('created');
    expect(screen.queryByText(t('results.filters.chip.student', { name: 'alice-sub' }))).toBeNull();
  });

  it('#91: filter by quiz from the URL is a quizId query and a removable chip; sorting by score is a query too', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes/results?quiz=q1'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(requests('/api/results')[0]!.searchParams.get('quizId')).toBe('q1');
    const chip = screen.getByRole('button', {
      name: t('results.filters.remove', { label: t('results.filters.chip.quiz', { name: 'Kosti stehna' }) }),
    });
    await user.selectOptions(screen.getByLabelText(t('results.filters.sort.label')), 'percentage');
    expect(currentLocation()).toContain('sort=percentage');
    await waitFor(() =>
      expect(requests('/api/results').some((u) => u.searchParams.get('sortBy') === 'percentage')).toBe(true),
    );
    await user.click(chip);
    expect(currentLocation()).not.toContain('quiz=');
  });

  it('no results at all: the empty state sends to the quizzes; with a filter it says nothing matches', async () => {
    listing = () => json(page([]));
    render(remote(i18n, '/quizzes/results'));
    expect(await screen.findByText(t('results.empty.title'))).toBeTruthy();
    expect(screen.getByText(t('results.empty.student'))).toBeTruthy();
    cleanup();
    render(remote(i18n, '/quizzes/results?q=xyz'));
    expect(await screen.findByText(t('results.noMatch.title'))).toBeTruthy();
  });

  it('a failed load shows the problem text and Zkusit znovu, which asks again', async () => {
    const user = userEvent.setup();
    listing = () => problem(503, 'SERVICE_UNAVAILABLE');
    render(remote(i18n, '/quizzes/results'));
    const retry = await screen.findByRole('button', { name: t('common.retry') });
    expect(screen.getByText(t('results.error'))).toBeTruthy();
    // #425: the count does not keep saying "Počítám výsledky…" next to the error; its live region stays, empty.
    expect(screen.queryByText(t('results.counting'))).toBeNull();
    expect(screen.getAllByRole('status').find((s) => s.closest('form'))?.textContent).toBe('');
    listing = () => json(page([result()]));
    await user.click(retry);
    expect(await screen.findByRole('link', { name: 'Kosti stehna' })).toBeTruthy();
    // …and once the retry succeeds, the same region says the count.
    expect(screen.getByText(t('results.count', { count: 1 }))).toBeTruthy();
  });

  it.each([
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
  ])(
    '#410: a refused load (%i) shows its error after one request, under the shell’s default retries',
    async (status, code) => {
      listing = () => problem(status, code);
      render(remote(i18n, '/quizzes/results', shellQueryClient()));
      expect(await screen.findByText(t('results.error'))).toBeTruthy();
      expect(requests('/api/results')).toHaveLength(1);
    },
  );

  it('#410: an outage (503) is still asked again under the shell’s default retries before the error shows', async () => {
    listing = () => problem(503, 'SERVICE_UNAVAILABLE');
    render(remote(i18n, '/quizzes/results', shellQueryClient()));
    expect(await screen.findByText(t('results.error'), {}, { timeout: 5000 })).toBeTruthy();
    expect(requests('/api/results')).toHaveLength(4);
  });

  it('more than a page: pagination links keep the filters and the count says the total', async () => {
    listing = () => json(page([result()], 45));
    render(remote(i18n, '/quizzes/results?quiz=q1'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(screen.getByText(t('results.range', { from: 1, to: 20, total: 45 }))).toBeTruthy();
    const next = screen.getByRole('link', { name: t('results.pagination.next') });
    expect(next.getAttribute('href')).toContain('quiz=q1');
    expect(next.getAttribute('href')).toContain('page=2');
  });

  it.each(['results.pagination.previous', 'page 1'])(
    '#764: from page 2 without a filter, "%s" leads to page 1 of the results',
    async (control) => {
      listing = () => json(page([result()], 45));
      render(remote(i18n, '/quizzes/results?page=2'));
      await screen.findByRole('link', { name: 'Kosti stehna' });
      const name = control === 'page 1' ? t('results.pagination.page', { page: 1 }) : t(control);
      expect(screen.getByRole('link', { name }).getAttribute('href')).toBe('/quizzes/results');
    },
  );
});
