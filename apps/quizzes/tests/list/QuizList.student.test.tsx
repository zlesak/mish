// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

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
  creatorId: 'alice-sub',
  creatorName: 'Alice Nováková',
  ownerName: 'Alice Nováková',
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const answer = async (input: RequestInfo | URL) => {
  const path = new URL(String(input), 'https://app').pathname;
  if (path === '/api/results')
    return json({
      total: 1,
      page: 0,
      elements: [{ quizId: 'q1', percentage: 86.4, totalScore: 108, maxScore: 125, id: 'r1' }],
    });
  return json({ total: 1, page: 0, elements: [quiz] });
};
const fetchSpy = vi.fn(answer);
const listCalls = () =>
  fetchSpy.mock.calls.map(([url]) => new URL(String(url), 'https://app')).filter((u) => u.pathname === '/api/quizzes');

beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('../../src/list/QuizList'), import('../../src/list/FilterFields')]);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('quizzes listing for a student', () => {
  it('#724: asks the last results of the quizzes of the page, so no row is left out', async () => {
    render(remote(i18n, '/quizzes'));
    await screen.findByText(/Naposledy splněno, 86\s?%/);
    const asked = fetchSpy.mock.calls
      .map(([url]) => new URL(String(url), 'https://app'))
      .filter((u) => u.pathname === '/api/results');
    expect(asked.map((u) => [u.searchParams.getAll('quizId'), u.searchParams.get('latestPerQuiz')])).toEqual([
      [['q1'], 'true'],
    ]);
  });

  it.each([
    [30, 'list.ownTimed'],
    [0, 'list.ownNoTime'],
  ])('QZ-095: a row says her own limit (%i minutes)', async (ownTimeLimit, key) => {
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'https://app').pathname === '/api/quizzes'
        ? json({ total: 1, page: 0, elements: [{ ...quiz, timeLimit: 20, ownTimeLimit }] })
        : answer(input),
    );
    render(remote(i18n, '/quizzes'));
    expect(await screen.findByText(i18n.t(`quizzes:${key}`, { minutes: ownTimeLimit }))).toBeTruthy();
    expect(screen.queryByText(i18n.t('quizzes:list.timed', { minutes: 20 }))).toBeNull();
    fetchSpy.mockImplementation(answer);
  });

  it('#1021: the last result is judged by the limit of its attempt', async () => {
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
      new URL(String(input), 'https://app').pathname === '/api/results'
        ? json({
            total: 1,
            page: 0,
            elements: [{ quizId: 'q1', percentage: 79.6, totalScore: 199, maxScore: 250, passPercent: 80, id: 'r1' }],
          })
        : answer(input),
    );
    render(remote(i18n, '/quizzes'));
    expect(await screen.findByText(/Naposledy nesplněno, 79\s?%/)).toBeTruthy();
    fetchSpy.mockImplementation(answer);
  });

  it('#1058: a row says the date of the quiz and whether it has passed', async () => {
    const q = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quizzes:${key}`, values);
    const [, past] = q('list.meta.duePast', { date: '|' }).split('|');
    const dated = (pastDue: boolean) =>
      fetchSpy.mockImplementation(async (input: RequestInfo | URL) =>
        new URL(String(input), 'https://app').pathname === '/api/quizzes'
          ? json({ total: 1, page: 0, elements: [{ ...quiz, dueAt: '2027-01-15T12:00:00.000Z', pastDue }] })
          : answer(input),
      );
    const value = async () => (await screen.findByText(q('list.meta.due'))).parentElement!.textContent;
    dated(false);
    render(remote(i18n, '/quizzes'));
    expect(await value()).toContain('2027');
    expect(await value()).not.toContain(past);
    cleanup();
    dated(true);
    render(remote(i18n, '/quizzes'));
    expect(await value()).toContain(past);
    fetchSpy.mockImplementation(answer);
  });

  it('has no scope switch, no create button, no state badge, and shows the last result', async () => {
    render(remote(i18n, '/quizzes?scope=mine&state=draft'));
    const link = await screen.findByRole('link', { name: 'Kosti stehna' });
    const row = link.closest('li')!;
    expect(await within(row).findByText(/Naposledy splněno, 86\s?%/)).toBeTruthy();
    expect(screen.queryByRole('link', { name: i18n.t('quizzes:list.create') })).toBeNull();
    expect(screen.queryByText(i18n.t('quizzes:list.filters.scope.mineDrafts'))).toBeNull();
    expect(within(row).queryByText(i18n.t('quizzes:list.state.published'))).toBeNull();
    expect(within(row).queryByRole('link', { name: /Upravit|Otevřít/ })).toBeNull();
    // Teacher-only parameters from a shared link are never sent (D7).
    const p = listCalls().at(-1)!.searchParams;
    expect([p.get('state'), p.get('ownerId')]).toEqual([null, null]);
  });

  // #1015: the result comes after the list; its place is in the row from the start, so nothing moves when it lands.
  it('keeps the place of the last result in a row that has none', async () => {
    fetchSpy.mockImplementation(async (input: RequestInfo | URL) => {
      const path = new URL(String(input), 'https://app').pathname;
      return json(
        path === '/api/results' ? { total: 0, page: 0, elements: [] } : { total: 1, page: 0, elements: [quiz] },
      );
    });
    render(remote(i18n, '/quizzes'));
    const row = (await screen.findByRole('link', { name: 'Kosti stehna' })).closest('li')!;
    expect(row.querySelector('[class*="lastResult"]')).not.toBeNull();
    expect(within(row).queryByText(/Naposledy/)).toBeNull();
    fetchSpy.mockImplementation(answer);
  });

  it('M3-12: the row names the author, the same names the Autor filter offers', async () => {
    render(remote(i18n, '/quizzes'));
    const row = (await screen.findByRole('link', { name: 'Kosti stehna' })).closest('li')!;
    expect(within(row).getByText('Alice Nováková')).toBeTruthy();
  });

  it('M3-12: the "Filtry" panel of a student has no Stav; Autor offers the authors of the rows', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('quizzes:list.filters.panel')) }));
    // #283: Autor is a combobox; its list offers the authors of the rows.
    const author = await screen.findByRole(
      'combobox',
      { name: i18n.t('quizzes:list.filters.owner') },
      { timeout: 10_000 },
    );
    await user.click(author);
    expect(within(await screen.findByRole('listbox')).getByRole('option', { name: 'Alice Nováková' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: i18n.t('quizzes:list.filters.state.label') })).toBeNull();
    // #253 compact: a student has no Upraveno od–do either.
    expect(screen.queryByLabelText(i18n.t('quizzes:list.filters.updatedFrom'))).toBeNull();
  });

  it('an empty listing says the student text', async () => {
    fetchSpy.mockImplementationOnce(async () => json({ total: 0, page: 0, elements: [] }));
    render(remote(i18n, '/quizzes'));
    expect(await screen.findByText(i18n.t('quizzes:list.empty.student'))).toBeTruthy();
  });

  it('#425: a failed load shows the error; the count says nothing, not "Počítám kvízy…"', async () => {
    const ok = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (input) =>
      new URL(String(input), 'https://app').pathname === '/api/quizzes'
        ? new Response(
            JSON.stringify({ type: 'about:blank', title: 'Error', status: 503, code: 'SERVICE_UNAVAILABLE' }),
            {
              status: 503,
              headers: { 'Content-Type': 'application/problem+json' },
            },
          )
        : ok(input),
    );
    try {
      render(remote(i18n, '/quizzes'));
      expect(await screen.findByText(i18n.t('quizzes:list.error'))).toBeTruthy();
      expect(screen.queryByText(i18n.t('quizzes:list.counting'))).toBeNull();
      // The count's live region stays, empty: the error notification is what is said.
      const region = screen.getAllByRole('status').find((s) => s.closest('form'));
      expect(region?.textContent).toBe('');
    } finally {
      fetchSpy.mockImplementation(ok);
    }
  });
});
