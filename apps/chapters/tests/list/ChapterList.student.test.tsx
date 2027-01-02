// @vitest-environment jsdom
// One persona per file: @mish/auth is configured once per page (module), like in the shell.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

let i18n: I18n;
const page = {
  total: 2,
  page: 0,
  elements: [
    {
      id: 'c1',
      name: 'Stehenní kost',
      description: '<b>není HTML</b>',
      state: 'published',
      ownerId: 'alice-sub',
      creatorId: 'alice-sub',
      creatorName: 'alice',
      ownerName: 'alice',
      updated: '2026-11-26T10:00:00Z',
      modelIds: ['m1', 'm2'],
    },
    {
      id: 'c2',
      name: 'Kyčelní kloub',
      state: 'draft',
      ownerId: 'dana-sub',
      creatorId: 'dana-sub',
      creatorName: 'dana',
      ownerName: 'dana',
      updated: '2026-11-24T10:00:00Z',
      modelIds: ['m1'],
    },
  ],
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const answer = async (input: RequestInfo | URL) =>
  new URL(String(input), 'https://app').pathname === '/api/models/batch'
    ? json([{ id: 'm1', name: 'Femur' }])
    : json(page);
const fetchSpy = vi.fn(answer);

const requested = () =>
  fetchSpy.mock.calls
    .map(([url]) => new URL(String(url), 'https://app'))
    .findLast((u) => u.pathname === '/api/chapters')!;

beforeAll(async () => {
  i18n = await loadI18n();
  // The listing is a lazy chunk; loaded here once, so the tests' waits measure the page, not the module import.
  await import('../../src/list/ChapterList');
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('chapters listing for a student', () => {
  beforeAll(async () => {
    await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  });

  it('no state badges, and a shared teacher link brings no scope or state into the request (D7)', async () => {
    render(remote(i18n, '/chapters?scope=mine&state=draft'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(screen.queryByText(i18n.t('chapters:list.state.draft'))).toBeNull();
    expect(requested().searchParams.has('ownerId')).toBe(false);
    expect(requested().searchParams.has('state')).toBe(false);
    // No way into the editor (M2-10): Vytvořit kapitolu is for teachers.
    expect(screen.queryByRole('link', { name: i18n.t('chapters:list.create') })).toBeNull();
    // Nor Importovat z Moodle (M2-11; the flag is on by default).
    expect(screen.queryByRole('button', { name: i18n.t('chapters:import.open') })).toBeNull();
  });

  it('#674: a row with a picture of its model shows it beside the name; a row without one has no place for it', async () => {
    URL.createObjectURL = () => 'blob:picture';
    URL.revokeObjectURL = () => undefined;
    const [first, second] = page.elements;
    fetchSpy.mockImplementation(async (input) => {
      const { pathname } = new URL(String(input), 'https://app');
      if (pathname === '/api/models/m1/pictures/p1')
        return new Response('png', { headers: { 'Content-Type': 'image/png' } });
      if (pathname === '/api/models/batch') return json([{ id: 'm1', name: 'Femur' }]);
      if (pathname === '/api/chapters/reading-progress') return json({ total: 0, page: 0, elements: [] });
      const pictured = { ...first, mainModelId: 'm1', mainModelPictureId: 'p1' };
      return json({ ...page, elements: [pictured, { ...second, mainModelId: 'm1', mainModelPictureId: null }] });
    });
    render(remote(i18n, '/chapters'));
    const row = async (name: string) => (await screen.findByRole('link', { name })).closest('li')!;
    const images = (await row('Stehenní kost')).querySelectorAll('img');
    expect([...images].map((image) => image.getAttribute('alt'))).toEqual(['']);
    await waitFor(() => expect(images[0]!.getAttribute('src')).toBe('blob:picture'));
    expect((await row('Kyčelní kloub')).querySelectorAll('img')).toHaveLength(0);
    fetchSpy.mockImplementation(answer);
  });

  // #457: a student finds "Zapsat se kódem" in the remote courses now; the chapters listing has no group links.
  it('no Zapsat se kódem and no Skupiny here (in the remote courses since #457)', async () => {
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    const hrefs = screen.getAllByRole('link').map((link) => link.getAttribute('href') ?? '');
    expect(hrefs.filter((href) => /\/(groups|join)(\/|$)/.test(href))).toEqual([]);
  });
});
