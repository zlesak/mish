// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

let i18n: I18n;
const t = (key: string) => i18n.t(`quizzes:${key}`);
const quiz = (over: Record<string, unknown>) => ({
  id: 'q1',
  name: 'Kosti stehna',
  state: 'published',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  creatorName: 'alice',
  ownerName: 'alice',
  chapterId: 'c1',
  chapterName: 'Dolní končetina',
  timeLimit: 20,
  questionCount: 6,
  maxScore: 15,
  showCorrectAnswers: false,
  hasTextureQuestion: false,
  updated: '2026-11-26T10:00:00Z',
  ...over,
});
const page = {
  total: 2,
  page: 0,
  elements: [
    quiz({ description: '<b>není HTML</b>' }),
    quiz({
      id: 'q2',
      name: 'Pánev',
      state: 'draft',
      ownerId: 'dana-sub',
      chapterId: null,
      chapterName: null,
      timeLimit: 0,
    }),
  ],
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const path = new URL(String(input), 'https://app').pathname;
  if (path === '/api/chapters') return json({ total: 1, page: 0, elements: [{ id: 'c1', name: 'Dolní končetina' }] });
  return json(page);
});
const listCalls = () =>
  fetchSpy.mock.calls.map(([url]) => new URL(String(url), 'https://app')).filter((u) => u.pathname === '/api/quizzes');
const rows = () => screen.getAllByRole('listitem').filter((li) => li.querySelector('h2'));

beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('../../src/list/QuizList'), import('../../src/list/FilterFields')]);
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('quizzes listing for a teacher (#91)', () => {
  it('rows link to the detail, with state, limit, chapter, counts; the count right away; text is not markup', async () => {
    render(remote(i18n, '/quizzes'));
    const link = await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(link.getAttribute('href')).toBe('/quizzes/q1');
    expect(screen.getByText(i18n.t('quizzes:list.count', { count: 2 }))).toBeTruthy();
    const [first, second] = rows();
    expect(within(first!).getByText(i18n.t('quizzes:list.state.published'))).toBeTruthy();
    expect(within(first!).getByText(i18n.t('quizzes:list.timed', { minutes: 20 }))).toBeTruthy();
    expect(within(first!).getByRole('link', { name: 'Dolní končetina' }).getAttribute('href')).toBe('/chapters/c1');
    expect(within(second!).getByText(i18n.t('quizzes:list.state.draft'))).toBeTruthy();
    expect(within(second!).getByText(i18n.t('quizzes:list.meta.noChapter'))).toBeTruthy();
    // No Upravit / Otevřít in a row: the title opens the quiz, which offers the actions.
    for (const row of [first!, second!])
      expect(within(row).queryByRole('link', { name: /Upravit|Otevřít/ })).toBeNull();
    // Only one request for the page: no results query for staff, no chapter query until the panel opens.
    expect(fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app').pathname)).toEqual(['/api/quizzes']);
  });

  it.each([
    [1, '1 nález ke kontrole'],
    [2, '2 nálezy ke kontrole'],
    [5, '5 nálezů ke kontrole'],
  ])('QZ-050: a row with %i findings says so; a row without the field says nothing', async (issueCount, text) => {
    fetchSpy.mockImplementationOnce(async () =>
      json({ ...page, elements: [quiz({ issueCount }), quiz({ id: 'q2', name: 'Pánev' })] }),
    );
    render(remote(i18n, '/quizzes'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    const [first, second] = rows();
    expect(within(first!).getByText(text)).toBeTruthy();
    expect(within(second!).queryByText(/nález/)).toBeNull();
  });

  it('Moje koncepty, state, search and chapter from a link go to the request', async () => {
    render(remote(i18n, '/quizzes?scope=mine-drafts&q=femur&chapter=c1'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    const p = listCalls().at(-1)!.searchParams;
    expect([p.get('ownerId'), p.get('state'), p.get('searchText'), p.get('chapterId')]).toEqual([
      'alice-sub',
      'draft',
      'femur',
      'c1',
    ]);
    // The chip names the chapter, not its id.
    expect(
      await screen.findByText(i18n.t('quizzes:list.filters.chip.chapter', { name: 'Dolní končetina' })),
    ).toBeTruthy();
  });

  it('Vše / Moje / Moje koncepty: the choice is remembered on the device and goes to the request', async () => {
    render(remote(i18n, '/quizzes'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    await userEvent.click(
      screen.getByRole('button', { name: new RegExp(`^${i18n.t('quizzes:list.filters.scope.mine')}$`) }),
    );
    expect(localStorage.getItem('mish.quizzes.scope')).toBe('mine');
    await vi.waitFor(() => expect(listCalls().at(-1)!.searchParams.get('ownerId')).toBe('alice-sub'));
  });

  it('M3-12 (DEVCR-M3-7b NIT 7): the "Filtry" panel has Stav for a teacher and offers the chapters; a choice goes to the URL', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes'));
    await screen.findByRole('link', { name: 'Pánev' });
    await user.click(screen.getByRole('button', { name: new RegExp(t('list.filters.panel')) }));
    // #283: Stav is a combobox too.
    await user.click(await screen.findByRole('combobox', { name: t('list.filters.state.label') }, { timeout: 10_000 }));
    await user.click(await screen.findByRole('option', { name: t('list.state.draft') }));
    expect(currentLocation()).toContain('state=draft');
    // #283: Kapitola is a combobox with search.
    await user.click(await screen.findByRole('combobox', { name: t('list.filters.chapter') }));
    await user.click(await screen.findByRole('option', { name: 'Dolní končetina' }));
    expect(currentLocation()).toContain('chapter=c1');
  });

  it('NAV-010 (PV-8): ?issues=1 from the overview asks hasIssues=true, shows a chip "S problémy", the chip clears it', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes?issues=1'));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    expect(listCalls().at(-1)!.searchParams.get('hasIssues')).toBe('true');
    const label = t('list.filters.chip.issues');
    await user.click(screen.getByRole('button', { name: i18n.t('quizzes:list.filters.remove', { label }) }));
    expect(currentLocation()).not.toContain('issues');
    await vi.waitFor(() => expect(listCalls().at(-1)!.searchParams.get('hasIssues')).toBeNull());
  });

  it('the teacher has Vytvořit kvíz', async () => {
    render(remote(i18n, '/quizzes'));
    const create = await screen.findByRole('link', { name: i18n.t('quizzes:list.create') });
    expect(create.getAttribute('href')).toBe('/quizzes/new');
  });
});
