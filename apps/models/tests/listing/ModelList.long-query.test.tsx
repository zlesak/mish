// @vitest-environment jsdom
// zlesak/mish#409 (as the chapters listing in #391): a search text over the API's limit (listModels `searchText` ≤ 200,
// apps/api queryText(200)) is cut at a whole word before it is sent, and the page says so in a polite status; the box
// and the link (`?q=`) keep what the user wrote. The QueryClient has the shell's default retries (only the delay is 0),
// so a refused or repeated request would show as an extra one.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentSearch, loadI18n, remote, shellQueryClient } from '../render';

let i18n: I18n;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status < 300 ? 'application/json' : 'application/problem+json' },
  });
const model = {
  id: 'm1',
  name: 'Stehenní kost',
  state: 'published',
  processingState: 'ready',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  creatorName: 'alice',
  ownerName: 'alice',
  updated: '2026-11-26T10:00:00Z',
  otherTextures: [],
};
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  // The server's own check: more than 200 characters is a 400 TOO_BIG.
  if ((url.searchParams.get('searchText') ?? '').length > 200)
    return json(
      {
        type: '/problems/request-invalid',
        title: 'Bad Request',
        status: 400,
        code: 'REQUEST_INVALID',
        errors: [{ parameter: 'searchText', code: 'TOO_BIG' }],
      },
      400,
    );
  return json({ total: 1, page: 0, elements: [model] });
});
const listRequests = () =>
  fetchSpy.mock.calls.map(([url]) => new URL(String(url), 'https://app')).filter((u) => u.pathname === '/api/models');
const sentText = () => listRequests().at(-1)?.searchParams.get('searchText');
const statusRegions = () => [...document.querySelectorAll('[role="status"]')];
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
const shortenedNotice = () => i18n.t('common:searchNotice.shortened', { max: 200 });
const searchBox = () => screen.getByRole<HTMLInputElement>('searchbox', { name: i18n.t('models:filters.search') });

/** 20 words of 9 letters with a space after each but the last, then "xy": 202 characters. */
const twentyWords = Array.from({ length: 20 }, () => 'abcdefghi').join(' ');
const q202 = `${twentyWords} xy`;

beforeAll(async () => {
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});

describe('#409 the models listing keeps the search text within 200 characters', () => {
  it('?q= of 202 characters: one request with its whole words up to 200, a polite notice, the box and link keep all', async () => {
    expect(q202).toHaveLength(202);
    render(remote(i18n, `/models?q=${encodeURIComponent(q202)}`, shellQueryClient()));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    await settle();
    expect(listRequests()).toHaveLength(1);
    expect(sentText()).toBe(twentyWords);
    expect(screen.getByText(shortenedNotice()).closest('[role="status"]')).toBeTruthy();
    expect(screen.queryByText(i18n.t('models:list.error'))).toBeNull();
    expect(searchBox().value).toBe(q202);
    expect(new URLSearchParams(currentSearch()).get('q')).toBe(q202);
  });

  it('typing past the limit shortens too and the notice comes in a region that was there before; deleting removes it', async () => {
    const user = userEvent.setup();
    render(remote(i18n, `/models?q=${encodeURIComponent('x'.repeat(199))}`, shellQueryClient()));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    const regionsBefore = statusRegions();
    await user.type(searchBox(), 'yz');
    const region = (await screen.findByText(shortenedNotice())).closest('[role="status"]')!;
    expect(regionsBefore).toContain(region);
    await vi.waitFor(() => expect(sentText()).toBe(`${'x'.repeat(199)}y`));
    expect(new URLSearchParams(currentSearch()).get('q')).toBe(`${'x'.repeat(199)}yz`);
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
      render(remote(i18n, `/models?q=${encodeURIComponent(q)}`, shellQueryClient()));
      await screen.findByRole('link', { name: 'Stehenní kost' });
      await settle();
      expect(listRequests()).toHaveLength(1);
      expect(sentText()).toBe('x'.repeat(200));
      expect(screen.queryByText(shortenedNotice())).toBeNull();
      cleanup();
      fetchSpy.mockClear();
    }
  });
});
