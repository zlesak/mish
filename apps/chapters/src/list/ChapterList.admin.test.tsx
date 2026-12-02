// @vitest-environment jsdom
// One persona per file (@mish/auth is configured once per page). V11-8 (#120, Q14 B): an admin manages (reads) every
// group, so the listing offers Skupiny → /chapters/skupiny; they cannot found a chapter and have no use for the join link.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

let i18n: I18n;
const empty = { total: 0, page: 0, elements: [] };
beforeAll(async () => {
  i18n = await loadI18n();
  await import('./ChapterList');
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
  it('Skupiny → /chapters/skupiny and Zapsat se kódem → /chapters/zapis (#234); no Vytvořit kapitolu', async () => {
    render(remote(i18n, '/chapters'));
    const groups = await screen.findByRole('link', { name: i18n.t('chapters:list.groups') });
    expect(groups.getAttribute('href')).toBe('/chapters/skupiny');
    expect(screen.getByRole('link', { name: i18n.t('chapters:list.joinByCode') }).getAttribute('href')).toBe(
      '/chapters/zapis',
    );
    expect(screen.queryByRole('link', { name: i18n.t('chapters:list.create') })).toBeNull();
  });
});
