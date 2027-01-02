// @vitest-environment jsdom
// zlesak/mish#409 (as the chapters listing in #391): a search text over the API's limit (listQuizzes `searchText` ≤ 200,
// apps/api queryText(200)) is cut at a whole word before it is sent, and the page says so in a polite status; the box
// and the link (`?q=`) keep what the user wrote. The "Kapitola" picker's search (listChapters `name`, queryText(200))
// is cut silently. The QueryClient has the shell's default retries (only the delay is 0), so a refused or repeated
// request would show as an extra one.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, shellQueryClient } from '../render';

let i18n: I18n;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status < 300 ? 'application/json' : 'application/problem+json' },
  });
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
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  // The server's own checks: `searchText` and `name` over 200 characters are a 400 TOO_BIG.
  for (const parameter of ['searchText', 'name'])
    if ((url.searchParams.get(parameter) ?? '').length > 200)
      return json(
        {
          type: '/problems/request-invalid',
          title: 'Bad Request',
          status: 400,
          code: 'REQUEST_INVALID',
          errors: [{ parameter, code: 'TOO_BIG' }],
        },
        400,
      );
  if (url.pathname === '/api/results') return json({ total: 0, page: 0, elements: [] });
  if (url.pathname === '/api/chapters') return json({ total: 1, page: 0, elements: [{ id: 'c1', name: 'Femur' }] });
  return json({ total: 1, page: 0, elements: [quiz] });
});
const requests = (pathname: string) =>
  fetchSpy.mock.calls.map(([url]) => new URL(String(url), 'https://app')).filter((u) => u.pathname === pathname);
const listRequests = () => requests('/api/quizzes');
const sentText = () => listRequests().at(-1)?.searchParams.get('searchText');
const statusRegions = () => [...document.querySelectorAll('[role="status"]')];
const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));
const shortenedNotice = () => i18n.t('common:searchNotice.shortened', { max: 200 });
const searchBox = () =>
  screen.getByRole<HTMLInputElement>('searchbox', { name: i18n.t('quizzes:list.filters.search') });
const linkQuery = () => new URL(currentLocation(), 'https://app').searchParams.get('q');

/** 20 words of 9 letters with a space after each but the last, then "xy": 202 characters. */
const twentyWords = Array.from({ length: 20 }, () => 'abcdefghi').join(' ');
const q202 = `${twentyWords} xy`;

beforeAll(async () => {
  i18n = await loadI18n();
  await Promise.all([import('../../src/list/QuizList'), import('../../src/list/FilterFields')]);
  vi.stubGlobal('fetch', fetchSpy);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('#409 the quizzes listing keeps the search text within 200 characters', () => {
  it('?q= of 202 characters: one request with its whole words up to 200, a polite notice, the box and link keep all', async () => {
    expect(q202).toHaveLength(202);
    render(remote(i18n, `/quizzes?q=${encodeURIComponent(q202)}`, shellQueryClient()));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    await settle();
    expect(listRequests()).toHaveLength(1);
    expect(sentText()).toBe(twentyWords);
    expect(screen.getByText(shortenedNotice()).closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByText(i18n.t('quizzes:list.error'))).toBeNull();
    expect(searchBox().value).toBe(q202);
    expect(linkQuery()).toBe(q202);
  });

  it('typing past the limit shortens too and the notice comes in a region that was there before; deleting removes it', async () => {
    const user = userEvent.setup();
    render(remote(i18n, `/quizzes?q=${encodeURIComponent('x'.repeat(199))}`, shellQueryClient()));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    const regionsBefore = statusRegions();
    await user.type(searchBox(), 'yz');
    const region = (await screen.findByText(shortenedNotice())).closest('[role="status"]')!;
    expect(regionsBefore).toContain(region);
    await vi.waitFor(() => expect(sentText()).toBe(`${'x'.repeat(199)}y`));
    expect(linkQuery()).toBe(`${'x'.repeat(199)}yz`);
    expect(searchBox().value).toBe(`${'x'.repeat(199)}yz`);
    await user.type(searchBox(), '{Backspace}{Backspace}');
    await vi.waitFor(() => expect(sentText()).toBe('x'.repeat(199)));
    expect(screen.queryByText(shortenedNotice())).toBeNull();
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe('');
    expect(listRequests().every((u) => (u.searchParams.get('searchText') ?? '').length <= 200)).toBe(true);
  });

  it('exactly 200 characters, and 201 with a trailing space, are sent whole once, without a notice', async () => {
    for (const q of ['x'.repeat(200), `${'x'.repeat(200)} `]) {
      render(remote(i18n, `/quizzes?q=${encodeURIComponent(q)}`, shellQueryClient()));
      await screen.findByRole('link', { name: 'Kosti stehna' });
      await settle();
      expect(listRequests()).toHaveLength(1);
      expect(sentText()).toBe('x'.repeat(200));
      expect(screen.queryByText(shortenedNotice())).toBeNull();
      cleanup();
      fetchSpy.mockClear();
    }
  });

  it('the "Kapitola" picker: a pasted text over 200 asks for its whole words up to 200, silently', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/quizzes', shellQueryClient()));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('quizzes:list.filters.panel')) }));
    const chapter = await screen.findByRole(
      'combobox',
      { name: i18n.t('quizzes:list.filters.chapter') },
      { timeout: 10_000 },
    );
    await user.click(chapter);
    await user.paste(q202);
    await vi.waitFor(() => expect(requests('/api/chapters').at(-1)?.searchParams.get('name')).toBe(twentyWords));
    await settle();
    expect(requests('/api/chapters').every((u) => (u.searchParams.get('name') ?? '').length <= 200)).toBe(true);
    expect((chapter as HTMLInputElement).value).toBe(q202);
    expect(screen.queryByText(shortenedNotice())).toBeNull();
  });
});
