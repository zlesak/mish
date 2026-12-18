// @vitest-environment jsdom
// PV-11 (#53): "Hledat v obsahu" in the chapters listing — results of searchChapters with snippets per subchapter,
// highlights drawn from offsets with <mark> (never as HTML, SRC-023, S8) and links into the reader's subchapter.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { I18nextProvider } from '@mish/i18n';
import ChaptersApp from '../App';
import { events, loadI18n, NotFound, Page, remote, RequireRole, testQueryClient } from '../test/render';
import listStyles from './ChapterList.module.css';
import { snippetPieces } from './SearchResults';

let i18n: I18n;
const hit = (id: string, name: string, snippets: unknown[]) => ({
  id,
  name,
  description: null,
  state: 'published',
  ownerId: 'alice-sub',
  creatorId: 'alice-sub',
  creatorName: 'alice',
  created: '2026-11-20T10:00:00Z',
  updated: '2026-11-26T10:00:00Z',
  version: 1,
  mainModelId: 'm1',
  modelIds: ['m1'],
  snippets,
});
let hits: unknown[] = [];
let failSearch = false;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/search/chapters')
    return failSearch ? json({ type: 'about:blank', status: 500, code: 'INTERNAL' }, 500) : json(hits);
  if (url.pathname === '/api/models/batch') return json([]);
  return json({ total: 1, page: 0, elements: [hit('c9', 'Řádek výpisu', [])] });
});
const searches = () =>
  fetchSpy.mock.calls
    .map(([url]) => new URL(String(url), 'https://app'))
    .filter((u) => u.pathname === '/api/search/chapters');
const location = () => document.querySelector('[data-location]')!.getAttribute('data-location')!;
const toggle = () => screen.findByRole('checkbox', { name: i18n.t('chapters:contentSearch.toggleName') });

beforeAll(async () => {
  i18n = await loadI18n();
  await import('./ChapterList');
  await import('./SearchResults');
  vi.stubGlobal('fetch', fetchSpy);
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  hits = [];
  failSearch = false;
});

describe('snippetPieces (SRC-023)', () => {
  it('cuts the text at the highlights; invalid, overlapping or out-of-range offsets are dropped, never thrown', () => {
    expect(snippetPieces('Mozeček řídí', [{ start: 0, length: 7 }])).toEqual([
      { start: 0, text: 'Mozeček', mark: true },
      { start: 7, text: ' řídí', mark: false },
    ]);
    expect(
      snippetPieces('abcdef', [
        { start: 4, length: 1 },
        { start: 1, length: 2 },
        { start: 2, length: 2 },
        { start: 5, length: 9 },
        { start: -1, length: 2 },
        { start: 1.5, length: 1 },
      ]),
    ).toEqual([
      { start: 0, text: 'a', mark: false },
      { start: 1, text: 'bc', mark: true },
      { start: 3, text: 'd', mark: false },
      { start: 4, text: 'e', mark: true },
      { start: 5, text: 'f', mark: false },
    ]);
    expect(snippetPieces('', [])).toEqual([]);
  });
});

describe('Hledat v obsahu (PV-11)', () => {
  it('on with a query: searchChapters (limit 50), snippets with <mark>, links to the subchapter with the query', async () => {
    hits = [
      hit('c1', 'Mozek', [
        { subchapterId: 'h2', text: 'Kůra Mozeček a kůra.', highlights: [{ start: 5, length: 7 }] },
        { subchapterId: null, text: '… úvod mozeček …', highlights: [{ start: 7, length: 7 }] },
      ]),
      hit('c2', 'Mozeček v názvu', []),
    ];
    render(remote(i18n, '/chapters?q=mozecek&content=1'));
    const results = await screen.findByRole('region', { name: i18n.t('chapters:contentSearch.title') });
    expect((await toggle()) as HTMLInputElement).toHaveProperty('checked', true);
    await within(results).findByRole('link', { name: 'Mozek' });
    expect(searches().at(-1)!.searchParams.get('q')).toBe('mozecek');
    expect(searches().at(-1)!.searchParams.get('limit')).toBe('50');
    const snippet = within(results).getByRole('link', { name: 'Kůra Mozeček a kůra.' });
    expect(snippet.getAttribute('href')).toBe('/chapters/c1?subchapter=h2&q=mozecek');
    expect([...snippet.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['Mozeček']);
    expect(within(results).getByRole('link', { name: '… úvod mozeček …' }).getAttribute('href')).toBe(
      '/chapters/c1?q=mozecek',
    );
    expect(within(results).getByRole('link', { name: 'Mozek' }).getAttribute('href')).toBe('/chapters/c1');
    // a name-only hit says so instead of a snippet
    expect(within(results).getByText(i18n.t('chapters:contentSearch.nameOnly'))).toBeTruthy();
    expect(screen.getByText(i18n.t('chapters:contentSearch.count', { count: 2, query: 'mozecek' }))).toBeTruthy();
    // the listing's rows give way to the results
    expect(screen.queryByRole('link', { name: 'Řádek výpisu' })).toBeNull();
  });

  it('S8: snippet text with markup is shown as text — no element is created from it', async () => {
    hits = [
      hit('c1', 'Kapitola', [
        { subchapterId: 'h1', text: '<img src=x onerror=alert(1)> mozecek', highlights: [{ start: 29, length: 7 }] },
      ]),
    ];
    const { container } = render(remote(i18n, '/chapters?q=mozecek&content=1'));
    await screen.findByText('<img src=x onerror=alert(1)>', { exact: false });
    expect(container.querySelector('img')).toBeNull();
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['mozecek']);
  });

  it('off by default: the listing as before and no search request; checking it puts content=1 into the URL', async () => {
    render(remote(i18n, '/chapters?q=mozecek'));
    await screen.findByRole('link', { name: 'Řádek výpisu' });
    expect((await toggle()) as HTMLInputElement).toHaveProperty('checked', false);
    expect(searches()).toEqual([]);
    hits = [hit('c1', 'Mozek', [])];
    await userEvent.click(await toggle());
    expect(location()).toBe('/chapters?q=mozecek&content=1');
    await screen.findByRole('region', { name: i18n.t('chapters:contentSearch.title') });
    await userEvent.click(await toggle());
    expect(location()).toBe('/chapters?q=mozecek');
    await screen.findByRole('link', { name: 'Řádek výpisu' });
  });

  it('PR #348: the switch shows the click at once, not when the router has rendered the new URL (a transition)', async () => {
    render(remote(i18n, '/chapters?q=mozecek'));
    const box = (await toggle()) as HTMLInputElement;
    // Outside act(), as in a browser: react-router renders the new URL in a transition, later than the click event.
    const actEnv = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    actEnv.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      box.click();
      expect(box.checked).toBe(true);
      await waitFor(() => expect(location()).toMatch(/content=1/u));
      expect(box.checked).toBe(true);
    } finally {
      actEnv.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });

  it('PR #348: checked right after typing, before the search box has written its text: both stay in the URL', async () => {
    render(remote(i18n, '/chapters'));
    const box = await screen.findByRole('searchbox', { name: i18n.t('chapters:list.filters.search') });
    const user = userEvent.setup();
    await user.type(box, 'mozecek');
    // the search box writes ?q= only after its debounce; the switch is checked before that
    expect(location()).not.toContain('q=');
    await user.click(await toggle());
    expect(await toggle()).toHaveProperty('checked', true);
    await waitFor(() => expect(location()).toMatch(/q=mozecek/u));
    await new Promise((r) => setTimeout(r, 400));
    expect(new URLSearchParams(location().split('?')[1]).get('content')).toBe('1');
    expect(await toggle()).toHaveProperty('checked', true);
  });

  it('PR #348: typing more right after checking it keeps it checked (each write builds on the other)', async () => {
    render(remote(i18n, '/chapters?q=moz'));
    const box = await screen.findByRole('searchbox', { name: i18n.t('chapters:list.filters.search') });
    const user = userEvent.setup();
    await user.type(box, 'e');
    await new Promise((r) => setTimeout(r, 400));
    await user.click(await toggle());
    await user.type(box, 'cek');
    await waitFor(() => expect(location()).toMatch(/q=mozecek/u));
    await new Promise((r) => setTimeout(r, 400));
    expect(new URLSearchParams(location().split('?')[1]).get('content')).toBe('1');
    expect(await toggle()).toHaveProperty('checked', true);
  });

  it('on without a query: a hint and no request', async () => {
    render(remote(i18n, '/chapters?content=1'));
    expect(await screen.findByText(i18n.t('chapters:contentSearch.emptyQuery'))).toBeTruthy();
    expect(searches()).toEqual([]);
  });

  it('nothing found; 50 hits say the list is cut; an error offers a retry', async () => {
    render(remote(i18n, '/chapters?q=xyz&content=1'));
    expect(await screen.findByText(i18n.t('chapters:contentSearch.none.title'))).toBeTruthy();
    cleanup();
    hits = Array.from({ length: 50 }, (_, i) => hit(`c${i}`, `Kapitola ${i}`, []));
    render(remote(i18n, '/chapters?q=kost&content=1'));
    expect(await screen.findByText(i18n.t('chapters:contentSearch.limited', { limit: 50 }))).toBeTruthy();
    cleanup();
    failSearch = true;
    render(remote(i18n, '/chapters?q=kost&content=1'));
    expect(await screen.findByText(i18n.t('chapters:contentSearch.error'))).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('chapters:common.retry') })).toBeTruthy();
  });
});

describe('#448 "i v obsahu": the switch in the search row, its hint only while on', () => {
  const describedBy = (box: HTMLElement) => document.getElementById(box.getAttribute('aria-describedby')!)!;

  it('sits in the filter bar right after the search field; the visible text is part of its accessible name', async () => {
    render(remote(i18n, '/chapters?q=mozecek'));
    const box = await toggle();
    const bar = screen.getByRole('search', { name: i18n.t('chapters:list.filters.label') });
    const search = within(bar).getByRole('searchbox', { name: i18n.t('chapters:list.filters.search') });
    expect(bar.contains(box)).toBe(true);
    const controls = [...bar.querySelectorAll('input, select, button')];
    expect(controls.indexOf(box)).toBe(controls.indexOf(search) + 1);
    // WCAG 2.5.3: the label shown ("i v obsahu") is inside the name ("Hledat i v obsahu kapitol").
    const shown = box.closest('label')!.textContent!;
    expect(shown).toBe(i18n.t('chapters:contentSearch.toggle'));
    expect(i18n.t('chapters:contentSearch.toggleName')).toContain(shown);
  });

  it('off: no hint on screen, the explanation is there for screen readers only (aria-describedby)', async () => {
    render(remote(i18n, '/chapters?q=mozecek'));
    const box = await toggle();
    const description = describedBy(box);
    expect(description.textContent).toBe(i18n.t('chapters:contentSearch.toggleHint'));
    expect(description.className).toContain(listStyles.visuallyHidden);
    expect(screen.queryByText(i18n.t('chapters:contentSearch.activeHint'))).toBeNull();
  });

  it('on: one line above the content results, visible, and still the description of the switch', async () => {
    render(remote(i18n, '/chapters?q=mozecek&content=1'));
    const results = await screen.findByRole('region', { name: i18n.t('chapters:contentSearch.title') });
    const hint = screen.getByText(i18n.t('chapters:contentSearch.activeHint'));
    expect(hint.className).not.toContain(listStyles.visuallyHidden);
    expect(describedBy(await toggle())).toBe(hint);
    expect(hint.compareDocumentPosition(results) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(i18n.t('chapters:contentSearch.toggleHint'))).toBeNull();
  });

  it('toggling keeps the query and writes content=1, and the hint follows the switch', async () => {
    hits = [hit('c1', 'Mozek', [])];
    render(remote(i18n, '/chapters?q=mozecek'));
    await userEvent.click(await toggle());
    expect(location()).toBe('/chapters?q=mozecek&content=1');
    expect(await screen.findByText(i18n.t('chapters:contentSearch.activeHint'))).toBeTruthy();
    await userEvent.click(await toggle());
    expect(location()).toBe('/chapters?q=mozecek');
    expect(screen.queryByText(i18n.t('chapters:contentSearch.activeHint'))).toBeNull();
    expect(describedBy(await toggle()).className).toContain(listStyles.visuallyHidden);
  });

  it('Back after checking it: the URL loses content=1, the switch is unchecked again and the hint is gone', async () => {
    hits = [hit('c1', 'Mozek', [])];
    function Back() {
      const navigate = useNavigate();
      const at = useLocation();
      return (
        <>
          <button type="button" onClick={() => void navigate(-1)}>
            back
          </button>
          <output data-location={`${at.pathname}${at.search}`} />
        </>
      );
    }
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={testQueryClient()}>
          <MemoryRouter initialEntries={['/chapters?q=mozecek']}>
            <Routes>
              <Route
                path="/chapters/*"
                element={
                  <ChaptersApp
                    basePath="/chapters"
                    Page={Page}
                    NotFound={NotFound}
                    RequireRole={RequireRole}
                    events={events}
                  />
                }
              />
            </Routes>
            <Back />
          </MemoryRouter>
        </QueryClientProvider>
      </I18nextProvider>,
    );
    await userEvent.click(await toggle());
    expect(location()).toBe('/chapters?q=mozecek&content=1');
    expect(await screen.findByText(i18n.t('chapters:contentSearch.activeHint'))).toBeTruthy();
    expect(await toggle()).toHaveProperty('checked', true);
    await userEvent.click(screen.getByRole('button', { name: 'back' }));
    expect(location()).toBe('/chapters?q=mozecek');
    await screen.findByRole('link', { name: 'Řádek výpisu' });
    expect(await toggle()).toHaveProperty('checked', false);
    expect(screen.queryByText(i18n.t('chapters:contentSearch.activeHint'))).toBeNull();
    expect(screen.queryByRole('region', { name: i18n.t('chapters:contentSearch.title') })).toBeNull();
  });
});
