// @vitest-environment jsdom
// #462: the chapters listing has one search, and it is full text. `listChapters?searchText` finds a chapter by its
// name or its indexed text (SRC-007) and the other filters still apply. There is no "i v obsahu" switch, no view of
// snippets, and an old link with `content=1` opens the listing as usual (D8: no redirect).
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { currentLocation, loadI18n, remote } from '../render';

let i18n: I18n;
const page = {
  total: 1,
  page: 0,
  elements: [
    {
      id: 'c1',
      name: 'Lebka',
      state: 'published',
      ownerId: 'alice-sub',
      creatorId: 'alice-sub',
      creatorName: 'alice',
      ownerName: 'alice',
      updated: '2026-11-26T10:00:00Z',
      modelIds: ['m1'],
    },
  ],
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) =>
  new URL(String(input), 'https://app').pathname === '/api/models/batch' ? json([]) : json(page),
);
const requests = (pathname: string) =>
  fetchSpy.mock.calls.map(([url]) => new URL(String(url), 'https://app')).filter((u) => u.pathname === pathname);

beforeAll(async () => {
  i18n = await loadI18n();
  await import('../../src/list/ChapterList');
  vi.stubGlobal('fetch', fetchSpy);
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('#462 the listing search is the one full-text search', () => {
  it('the search row has no checkbox (the "i v obsahu" switch of #448 is gone), nor has the page', async () => {
    render(remote(i18n, '/chapters?q=mozecek'));
    await screen.findByRole('link', { name: 'Lebka' });
    const bar = screen.getByRole('search', { name: i18n.t('chapters:list.filters.label') });
    expect(within(bar).queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  // The hint is short enough not to be clipped in the search field at 320 px (about 128 px of text, Source Sans 3).
  it('the field says it looks in the text too; its label stays its name (the placeholder is only a hint)', async () => {
    render(remote(i18n, '/chapters'));
    const box = await screen.findByRole('searchbox', { name: i18n.t('chapters:list.filters.search') });
    expect(box.getAttribute('placeholder')).toBe(i18n.t('chapters:list.filters.searchPlaceholder'));
    expect(i18n.t('chapters:list.filters.searchPlaceholder')).toBe('Název nebo text');
  });

  it('q goes to listChapters as searchText together with the filters (SRC-007); the content search is not asked', async () => {
    render(remote(i18n, '/chapters?q=mozecek&owner=alice-sub&state=published&sort=updated'));
    await screen.findByRole('link', { name: 'Lebka' });
    const sent = requests('/api/chapters').at(-1)!.searchParams;
    expect(sent.get('searchText')).toBe('mozecek');
    expect(sent.getAll('ownerId')).toEqual(['alice-sub']);
    expect(sent.get('state')).toBe('published');
    expect(sent.get('sortBy')).toBe('updated');
    expect(requests('/api/search/chapters')).toEqual([]);
  });

  it('an old link with content=1 is ignored: the listing with q, its rows and count, and no other request', async () => {
    render(remote(i18n, '/chapters?q=mozecek&content=1'));
    await screen.findByRole('link', { name: 'Lebka' });
    expect(screen.getByText(i18n.t('chapters:list.count', { count: 1 }))).toBeTruthy();
    expect(requests('/api/chapters').at(-1)!.searchParams.get('searchText')).toBe('mozecek');
    expect(requests('/api/search/chapters')).toEqual([]);
    // Left as it is in the address (no redirect, D8); it means nothing any more.
    expect(currentLocation()).toBe('/chapters?q=mozecek&content=1');
  });
});
