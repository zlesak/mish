// @vitest-environment jsdom
// zlesak/mish#391: a search text over the API's limit (listChapters `searchText` ≤ 200) is cut at a whole word before
// it is sent, and the page says so; a 4xx is not retried. The QueryClient here has the shell's default retries (only
// the delay is 0), so a retry would show as an extra request.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, shellQueryClient } from '../render';

let i18n: I18n;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status < 300 ? 'application/json' : 'application/problem+json' },
  });
const tooBig = (parameter: string) =>
  json(
    {
      type: '/problems/request-invalid',
      title: 'Bad Request',
      status: 400,
      code: 'REQUEST_INVALID',
      errors: [{ parameter, code: 'TOO_BIG' }],
    },
    400,
  );
const down = () => json({ type: 'about:blank', title: 'Error', status: 500, code: 'INTERNAL_ERROR' }, 500);
const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  state: 'published',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  creatorName: 'alice',
  ownerName: 'alice',
  updated: '2026-11-26T10:00:00Z',
  modelIds: [],
};
/** What the server answers besides its own limits: `ok`, a 400 for any query, or a 500. */
let mode: 'ok' | 'invalid' | 'down' = 'ok';
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/models/batch') return json([]);
  if (url.pathname === '/api/chapters/reading-progress') return json({ total: 0, page: 0, elements: [] });
  if (mode === 'down') return down();
  if (mode === 'invalid' || (url.searchParams.get('searchText') ?? '').length > 200) return tooBig('searchText');
  return json({ total: 1, page: 0, elements: [chapter] });
});
const requests = (pathname: string) =>
  fetchSpy.mock.calls.map(([url]) => new URL(String(url), 'https://app')).filter((u) => u.pathname === pathname);
const listRequests = () => requests('/api/chapters');
const sentText = () => listRequests().at(-1)?.searchParams.get('searchText');
const statusRegions = () => [...document.querySelectorAll('[role="status"]')];
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
const shortenedNotice = (max: number) => i18n.t('common:searchNotice.shortened', { max });

/** 20 words of 9 letters with a space after each but the last, then "xy": 202 characters. */
const twentyWords = Array.from({ length: 20 }, () => 'abcdefghi').join(' ');
const q202 = `${twentyWords} xy`;

beforeAll(async () => {
  i18n = await loadI18n();
  await import('../../src/list/ChapterList');
  vi.stubGlobal('fetch', fetchSpy);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  mode = 'ok';
});

describe('#391 the chapters listing keeps the search text within 200 characters', () => {
  it('?q= of 202 characters from a link: the request carries its whole words up to 200, the page says it was shortened', async () => {
    expect(q202).toHaveLength(202);
    render(remote(i18n, `/chapters?q=${encodeURIComponent(q202)}`, shellQueryClient()));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(sentText()).toBe(twentyWords);
    const notice = screen.getByText(shortenedNotice(200));
    // A polite live region: a screen reader hears it without losing the focus in the search box.
    expect(notice.closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByText(i18n.t('chapters:list.error'))).toBeNull();
    // The box keeps what the user wrote; only the request is shortened.
    expect(
      screen.getByRole<HTMLInputElement>('searchbox', { name: i18n.t('chapters:list.filters.search') }).value,
    ).toBe(q202);
  });

  it('a pasted sentence over 200 characters is shortened the same way; no request is refused', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters', shellQueryClient()));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    await user.click(screen.getByRole('searchbox', { name: i18n.t('chapters:list.filters.search') }));
    await user.paste(q202);
    expect(await screen.findByText(shortenedNotice(200))).toBeTruthy();
    await vi.waitFor(() => expect(sentText()).toBe(twentyWords));
    expect(listRequests().every((u) => (u.searchParams.get('searchText') ?? '').length <= 200)).toBe(true);
  });

  it('typing past the limit shortens too; deleting back under it removes the notice', async () => {
    const user = userEvent.setup();
    render(remote(i18n, `/chapters?q=${encodeURIComponent('x'.repeat(199))}`, shellQueryClient()));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    const box = screen.getByRole('searchbox', { name: i18n.t('chapters:list.filters.search') });
    const regionsBefore = statusRegions();
    await user.type(box, 'yz');
    const region = (await screen.findByText(shortenedNotice(200))).closest('[role="status"]')!;
    // The live region existed before the notice (a region created with its text is often not announced).
    expect(regionsBefore).toContain(region);
    await vi.waitFor(() => expect(sentText()).toBe(`${'x'.repeat(199)}y`));
    await user.type(box, '{Backspace}{Backspace}');
    await vi.waitFor(() => expect(sentText()).toBe('x'.repeat(199)));
    expect(screen.queryByText(shortenedNotice(200))).toBeNull();
    // …and stays, empty, for the next time.
    expect(region.isConnected).toBe(true);
    expect(region.textContent).toBe('');
  });

  it('exactly 200 characters, and 201 with a trailing space, are sent whole without a notice', async () => {
    for (const q of ['x'.repeat(200), `${'x'.repeat(200)} `]) {
      render(remote(i18n, `/chapters?q=${encodeURIComponent(q)}`, shellQueryClient()));
      await screen.findByRole('link', { name: 'Stehenní kost' });
      expect(sentText()).toBe('x'.repeat(200));
      expect(screen.queryByText(shortenedNotice(200))).toBeNull();
      cleanup();
    }
  });

  it('a 400 from the server is asked once, not retried, and its error is shown', async () => {
    mode = 'invalid';
    render(remote(i18n, '/chapters?q=mozek', shellQueryClient()));
    expect(await screen.findByText(i18n.t('chapters:list.error'))).toBeTruthy();
    await settle();
    expect(listRequests()).toHaveLength(1);
    // The status line does not keep saying "Počítám kapitoly…" next to the error.
    expect(screen.queryByText(i18n.t('chapters:list.counting'))).toBeNull();
  });

  it('a 5xx is still retried (an outage may pass), so the 4xx rule is narrow', async () => {
    mode = 'down';
    render(remote(i18n, '/chapters?q=mozek', shellQueryClient()));
    expect(await screen.findByText(i18n.t('chapters:list.error'))).toBeTruthy();
    expect(listRequests()).toHaveLength(4);
  });
});

describe('#409 the "Obsahuje model" search of the Filtry panel keeps within 200 characters', () => {
  it('a pasted text over 200 characters asks for its whole words up to 200, silently (a combobox search)', async () => {
    const user = userEvent.setup();
    render(remote(i18n, '/chapters', shellQueryClient()));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    await user.click(screen.getByRole('button', { name: new RegExp(i18n.t('chapters:list.filters.panel')) }));
    const model = await screen.findByRole('combobox', { name: i18n.t('chapters:list.filters.model') });
    await user.click(model);
    await user.paste(q202);
    await vi.waitFor(() => expect(requests('/api/models').at(-1)?.searchParams.get('searchText')).toBe(twentyWords));
    await settle();
    expect(requests('/api/models').every((u) => (u.searchParams.get('searchText') ?? '').length <= 200)).toBe(true);
    // The box keeps what was pasted; the listing's own search was not touched, so it says nothing.
    expect((model as HTMLInputElement).value).toBe(q202);
    expect(screen.queryByText(shortenedNotice(200))).toBeNull();
  });
});
