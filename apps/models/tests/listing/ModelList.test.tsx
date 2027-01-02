// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote, shellQueryClient } from '../render';

let i18n: I18n;
const page = {
  total: 2,
  page: 0,
  elements: [
    {
      id: 'm1',
      name: 'Stehenní kost',
      state: 'published',
      processingState: 'ready',
      ownerId: 'alice-sub',
      creatorId: 'alice-sub',
      creatorName: 'alice',
      ownerName: 'alice',
      updated: '2026-11-26T10:00:00Z',
      mainTexture: { id: 't1' },
      otherTextures: [{ id: 't2' }],
    },
    {
      id: 'm2',
      name: 'Čéška',
      state: 'draft',
      processingState: 'ready',
      ownerId: 'dana-sub',
      creatorId: 'dana-sub',
      creatorName: 'dana',
      ownerName: 'dana',
      updated: '2026-11-24T10:00:00Z',
      otherTextures: [],
    },
  ],
};
const listed = async (_input: RequestInfo | URL) =>
  new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(listed);

beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

const forbidden = () =>
  new Response(JSON.stringify({ type: 'about:blank', title: 'Forbidden', status: 403, code: 'FORBIDDEN' }), {
    status: 403,
    headers: { 'Content-Type': 'application/problem+json' },
  });
/** The filter bar's live region with the count (the page has other status regions, e.g. the search notice). */
const countRegion = () => screen.getAllByRole('status').find((s) => s.closest('form'))!;

const requested = () => new URL(String(fetchSpy.mock.calls.at(-1)![0]), 'https://app');

describe('models listing for a teacher (#91)', () => {
  it('#856: a row with a picture of the model shows it beside the name; a row without one has no place for it', async () => {
    URL.createObjectURL = () => 'blob:picture';
    URL.revokeObjectURL = () => {};
    const [first, second] = page.elements;
    fetchSpy.mockImplementation(async (input) => {
      const { pathname } = new URL(String(input), 'https://app');
      if (pathname === '/api/models/m1/pictures/p1')
        return new Response('png', { headers: { 'Content-Type': 'image/png' } });
      const body = {
        ...page,
        elements: [
          { ...first, pictureId: 'p1' },
          { ...second, pictureId: null },
        ],
      };
      return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
    });
    try {
      render(remote(i18n, '/models'));
      await screen.findByRole('link', { name: 'Stehenní kost' });
      const [pictured, plain] = screen.getAllByRole('heading', { level: 2 }).map((h) => h.closest('li')!);
      const image = pictured!.querySelector('img')!;
      expect(image.getAttribute('alt')).toBe('');
      await waitFor(() => expect(image.getAttribute('src')).toBe('blob:picture'));
      expect(plain!.querySelector('img')).toBeNull();
    } finally {
      fetchSpy.mockImplementation(listed);
    }
  });

  it('#1003: an owner chip without a known name says so, not the id, and is removed as usual', async () => {
    render(remote(i18n, '/models?owner=zzz-sub'));
    const label = i18n.t('models:filters.chip.ownerUnnamed');
    const chip = await screen.findByRole('button', { name: i18n.t('models:filters.remove', { label }) });
    expect(document.body.textContent).not.toContain('zzz-sub');
    chip.click();
    await waitFor(() => expect(requested().searchParams.getAll('ownerId')).toEqual([]));
  });

  it('rows with state, the count right away, no Upravit in a row', async () => {
    render(remote(i18n, '/models'));
    expect(await screen.findByRole('link', { name: 'Stehenní kost' })).toBeTruthy();
    // The count's live region; the other (empty) one is the "search shortened" notice (#409).
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toEqual([
      i18n.t('models:list.count', { count: 2 }),
      '',
    ]);
    const rows = screen.getAllByRole('listitem').filter((li) => li.querySelector('h2'));
    expect(within(rows[0]!).getByText(i18n.t('models:state.published'))).toBeTruthy();
    expect(within(rows[1]!).getByText(i18n.t('models:state.draft'))).toBeTruthy();
    // The rows have no Upravit: editing is offered in the model's own page.
    for (const row of rows) expect(within(row).queryByRole('link', { name: /Upravit/ })).toBeNull();
    expect(requested().pathname).toBe('/api/models');
    expect(fetchSpy.mock.calls.at(-1)![0]).not.toContain('token');
  });

  it('#425: a failed load shows the error; the count says nothing, not "Hledám modely…"', async () => {
    const ok = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async () => forbidden());
    try {
      render(remote(i18n, '/models', shellQueryClient()));
      expect(await screen.findByText(i18n.t('models:list.error'))).toBeTruthy();
      expect(screen.queryByText(i18n.t('models:list.counting'))).toBeNull();
      // The count's live region stays, empty: the error notification is what is said.
      expect(countRegion().textContent).toBe('');
    } finally {
      fetchSpy.mockImplementation(ok);
    }
  });

  it('#425: a refetch that fails while rows are shown keeps the rows and their count (no error, no empty count)', async () => {
    const client = shellQueryClient();
    render(remote(i18n, '/models', client));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    const ok = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async () => forbidden());
    try {
      // Wait past the query's batched notification, so the page has rendered the failed refetch.
      await act(async () => {
        await client.refetchQueries({ type: 'active' });
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(
        client
          .getQueryCache()
          .findAll({ type: 'active' })
          .some((q) => q.state.status === 'error'),
      ).toBe(true);
      expect(screen.getByRole('link', { name: 'Stehenní kost' })).toBeTruthy();
      expect(screen.queryByText(i18n.t('models:list.error'))).toBeNull();
      expect(countRegion().textContent).toBe(i18n.t('models:list.count', { count: 2 }));
    } finally {
      fetchSpy.mockImplementation(ok);
    }
  });

  it('a link with a filter opens the same listing: Moje koncepty = my drafts in the request', async () => {
    render(remote(i18n, '/models?scope=mine-drafts&q=femur'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    const params = requested().searchParams;
    expect([params.get('ownerId'), params.get('state'), params.get('searchText')]).toEqual([
      'alice-sub',
      'draft',
      'femur',
    ]);
  });

  it('the remembered Moje applies to a listing opened without a scope (#57)', async () => {
    localStorage.setItem('mish.models.scope', 'mine');
    render(remote(i18n, '/models'));
    await vi.waitFor(() => expect(requested().searchParams.get('ownerId')).toBe('alice-sub'));
  });

  it('removing the chip of the scope is remembered too (#57)', async () => {
    localStorage.setItem('mish.models.scope', 'mine');
    render(remote(i18n, '/models'));
    const label = i18n.t('models:filters.scope.mine');
    const chip = await screen.findByRole('button', { name: i18n.t('models:filters.remove', { label }) });
    act(() => chip.click());
    await vi.waitFor(() => expect(requested().searchParams.get('ownerId')).toBeNull());
    expect(localStorage.getItem('mish.models.scope')).toBe('all');
  });

  it('the date fields are not rendered until the Filtry panel opens (lazy, listing budget)', async () => {
    render(remote(i18n, '/models'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(screen.queryByLabelText(i18n.t('models:filters.updatedFrom'))).toBeNull();
  });
});
