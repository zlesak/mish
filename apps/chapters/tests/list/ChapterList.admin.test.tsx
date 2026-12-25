// @vitest-environment jsdom
// One persona per file (@mish/auth is configured once per page). An admin cannot found a chapter (no Vytvořit kapitolu);
// the group pages and "Zapsat se kódem" are in the remote courses since #457, so the listing links to neither.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../auth';
import { loadI18n, remote } from '../render';

let i18n: I18n;
const empty = { total: 0, page: 0, elements: [] };
beforeAll(async () => {
  i18n = await loadI18n();
  await import('../../src/list/ChapterList');
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () => new Response(JSON.stringify(empty), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ),
  );
  await fakeAuth(tokensFor('carol-sub', ['student', 'admin'], 'carol')).restore();
});
afterEach(() => cleanup());

describe('chapters listing for an admin', () => {
  it('no Vytvořit kapitolu, and no Skupiny or Zapsat se kódem (in the remote courses since #457)', async () => {
    render(remote(i18n, '/chapters'));
    await screen.findByRole('heading', { level: 2, name: i18n.t('chapters:list.empty.title') });
    expect(screen.queryByRole('link', { name: i18n.t('chapters:list.create') })).toBeNull();
    const hrefs = screen.queryAllByRole('link').map((link) => link.getAttribute('href') ?? '');
    expect(hrefs.filter((href) => /\/(groups|join)(\/|$)/.test(href))).toEqual([]);
  });

  it('#669, CH-054: rows without a reading progress, and none asked for (also with the student role)', async () => {
    const chapter = { id: 'c1', name: 'Stehenní kost', state: 'published', modelIds: ['m1'] };
    const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
      void input;
      return new Response(JSON.stringify({ total: 1, page: 0, elements: [chapter] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);
    render(remote(i18n, '/chapters'));
    await screen.findByRole('link', { name: 'Stehenní kost' });
    expect(document.querySelector('[data-progress]')).toBeNull();
    expect(fetchSpy.mock.calls.filter(([url]) => String(url).includes('reading-progress'))).toEqual([]);
  });
});
