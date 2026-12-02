// @vitest-environment jsdom
// One persona per file: @mish/auth is configured once per page (module), like in the shell.
import { cleanup, render, screen } from '@testing-library/react';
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
      id: 'c1',
      name: 'Stehenní kost',
      description: '<b>není HTML</b>',
      state: 'published',
      ownerId: 'alice-sub',
      creatorId: 'alice-sub',
      creatorName: 'alice',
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
      updated: '2026-11-24T10:00:00Z',
      modelIds: ['m1'],
    },
  ],
};
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) =>
  new URL(String(input), 'https://app').pathname === '/api/models/batch'
    ? json([{ id: 'm1', name: 'Femur' }])
    : json(page),
);

const requested = () =>
  fetchSpy.mock.calls
    .map(([url]) => new URL(String(url), 'https://app'))
    .findLast((u) => u.pathname === '/api/chapters')!;

beforeAll(async () => {
  i18n = await loadI18n();
  // The listing is a lazy chunk; loaded here once, so the tests' waits measure the page, not the module import.
  await import('./ChapterList');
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
    render(remote(i18n, '/chapters?rozsah=mine&stav=draft'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(screen.queryByText(i18n.t('chapters:list.state.draft'))).toBeNull();
    expect(requested().searchParams.has('ownerId')).toBe(false);
    expect(requested().searchParams.has('state')).toBe(false);
    // No way into the editor (M2-10): Vytvořit kapitolu is for teachers.
    expect(screen.queryByRole('link', { name: i18n.t('chapters:list.create') })).toBeNull();
    // Nor Importovat z Moodle (M2-11; the flag is on by default).
    expect(screen.queryByRole('button', { name: i18n.t('chapters:import.open') })).toBeNull();
  });

  // V11-8 (#120, R62): a student finds the join page here, and no management link (it would lead to the 403 page).
  it('Zapsat se kódem → /chapters/zapis, and no Skupiny link', async () => {
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(screen.getByRole('link', { name: i18n.t('chapters:list.joinByCode') }).getAttribute('href')).toBe(
      '/chapters/zapis',
    );
    expect(screen.queryByRole('link', { name: i18n.t('chapters:list.groups') })).toBeNull();
  });
});
