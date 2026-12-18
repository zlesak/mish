// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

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
      updated: '2026-11-24T10:00:00Z',
      otherTextures: [],
    },
  ],
};
const fetchSpy = vi.fn(
  async (_input: RequestInfo | URL) =>
    new Response(JSON.stringify(page), { status: 200, headers: { 'Content-Type': 'application/json' } }),
);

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

const requested = () => new URL(String(fetchSpy.mock.calls.at(-1)![0]), 'https://app');

describe('models listing for a teacher (#91)', () => {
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

  it('the date fields are not rendered until the Filtry panel opens (lazy, listing budget)', async () => {
    render(remote(i18n, '/models'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(screen.queryByLabelText(i18n.t('models:filters.updatedFrom'))).toBeNull();
  });
});
