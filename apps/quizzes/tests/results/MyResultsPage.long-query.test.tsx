// @vitest-environment jsdom
// zlesak/mish#409 (as the chapters listing in #391): the results' search (listQuizResults `name`, apps/api
// queryText(200)) over 200 characters is cut at a whole word before it is sent, and the page says so in a polite
// status; the box and the link keep what the user wrote. The "Kvíz" and "Kapitola" pickers of the panel (listQuizzes
// `searchText`, listChapters `name`, both queryText(200)) are cut silently. The QueryClient has the shell's default
// retries (only the delay is 0), so a refused or repeated request would show as an extra one.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote, shellQueryClient, warmUp } from '../render';
import { fakeApi, json, page, problem, result } from './fakeResultsApi';

/** The server's own check: `parameter` over 200 characters is a 400, else `answer`. */
const within200 = (parameter: string, answer: () => Response) => (url: URL) =>
  (url.searchParams.get(parameter) ?? '').length > 200 ? problem(400, 'REQUEST_INVALID') : answer();
const { spy, requests } = fakeApi({
  '/api/results': within200('name', () => json(page([result()]))),
  '/api/quizzes': within200('searchText', () => json(page([{ id: 'q1', name: 'Kosti stehna' }]))),
  '/api/chapters': within200('name', () => json(page([{ id: 'c1', name: 'Dolní končetina' }]))),
});

let i18n: I18n;
const t = (key: string, values: Record<string, unknown> = {}) => i18n.t(`quiz-results:${key}`, values);
const listRequests = () => requests('/api/results');
const sentName = () => listRequests().at(-1)?.searchParams.get('name');
const statusRegions = () => [...document.querySelectorAll('[role="status"]')];
const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));
const shortenedNotice = () => i18n.t('common:searchNotice.shortened', { max: 200 });
const searchBox = () => screen.getByRole<HTMLInputElement>('searchbox', { name: t('results.filters.search') });
const linkQuery = () => new URL(currentLocation(), 'https://app').searchParams.get('q');

/** 20 words of 9 letters with a space after each but the last, then "xy": 202 characters. */
const twentyWords = Array.from({ length: 20 }, () => 'abcdefghi').join(' ');
const q202 = `${twentyWords} xy`;

beforeAll(async () => {
  i18n = await loadI18n();
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  vi.stubGlobal('fetch', spy);
  await import('../../src/results/FilterFields');
  await warmUp(i18n, '/quizzes/results');
});
afterEach(() => {
  cleanup();
  spy.mockClear();
});

describe('#409 the results listing keeps the search text within 200 characters', () => {
  it('?q= of 202 characters: one request with its whole words up to 200, a polite notice, the box and link keep all', async () => {
    expect(q202).toHaveLength(202);
    render(remote(i18n, `/quizzes/results?q=${encodeURIComponent(q202)}`, shellQueryClient()));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    await settle();
    expect(listRequests()).toHaveLength(1);
    expect(sentName()).toBe(twentyWords);
    expect(screen.getByText(shortenedNotice()).closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByText(t('results.error'))).toBeNull();
    expect(searchBox().value).toBe(q202);
    expect(linkQuery()).toBe(q202);
  });

  it('typing past the limit shortens too and the notice comes in a region that was there before; deleting removes it', async () => {
    const user = userEvent.setup();
    render(remote(i18n, `/quizzes/results?q=${encodeURIComponent('x'.repeat(199))}`, shellQueryClient()));
    await screen.findByRole('link', { name: 'Kosti stehna' });
    const regionsBefore = statusRegions();
    await user.type(searchBox(), 'yz');
    const region = (await screen.findByText(shortenedNotice())).closest('[role="status"]')!;
    expect(regionsBefore).toContain(region);
    await vi.waitFor(() => expect(sentName()).toBe(`${'x'.repeat(199)}y`));
    expect(linkQuery()).toBe(`${'x'.repeat(199)}yz`);
    expect(searchBox().value).toBe(`${'x'.repeat(199)}yz`);
    await user.type(searchBox(), '{Backspace}{Backspace}');
    await vi.waitFor(() => expect(sentName()).toBe('x'.repeat(199)));
    expect(screen.queryByText(shortenedNotice())).toBeNull();
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe('');
    expect(listRequests().every((u) => (u.searchParams.get('name') ?? '').length <= 200)).toBe(true);
  });

  it('exactly 200 characters, and 201 with a trailing space, are sent whole once, without a notice', async () => {
    for (const q of ['x'.repeat(200), `${'x'.repeat(200)} `]) {
      render(remote(i18n, `/quizzes/results?q=${encodeURIComponent(q)}`, shellQueryClient()));
      await screen.findByRole('link', { name: 'Kosti stehna' });
      await settle();
      expect(listRequests()).toHaveLength(1);
      expect(sentName()).toBe('x'.repeat(200));
      expect(screen.queryByText(shortenedNotice())).toBeNull();
      cleanup();
      spy.mockClear();
    }
  });

  it.each([
    ['results.filters.quiz', '/api/quizzes', 'searchText'],
    ['results.filters.chapter', '/api/chapters', 'name'],
  ])(
    'the %s picker: a pasted text over 200 asks for its whole words up to 200, silently',
    async (label, path, parameter) => {
      const user = userEvent.setup();
      render(remote(i18n, '/quizzes/results', shellQueryClient()));
      await screen.findByRole('link', { name: 'Kosti stehna' });
      await user.click(screen.getByRole('button', { name: new RegExp(t('results.filters.panel')) }));
      const field = await screen.findByRole('combobox', { name: t(label) }, { timeout: 10_000 });
      await user.click(field);
      await user.paste(q202);
      await vi.waitFor(() => expect(requests(path).at(-1)?.searchParams.get(parameter)).toBe(twentyWords));
      await settle();
      expect(requests(path).every((u) => (u.searchParams.get(parameter) ?? '').length <= 200)).toBe(true);
      expect((field as HTMLInputElement).value).toBe(q202);
      expect(screen.queryByText(shortenedNotice())).toBeNull();
    },
  );
});
