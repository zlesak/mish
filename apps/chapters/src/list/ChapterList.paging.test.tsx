// @vitest-environment jsdom
// One persona per file: @mish/auth is configured once per page (module), like in the shell.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

// DEVCR-M2-8 MINOR 3: a page past the end (an old shared link, chapters deleted meanwhile) is not "no chapters".
let i18n: I18n;
const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  return json({ total: 45, page: Number(url.searchParams.get('page')), elements: [] });
});

beforeAll(async () => {
  await fakeAuth(tokensFor('bart-sub', ['student'], 'bart')).restore();
  i18n = await loadI18n();
  // The listing is a lazy chunk; loaded here once, so the tests' waits measure the page, not the module import.
  await import('./ChapterList');
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => cleanup());

describe('a page past the end of the listing', () => {
  it('says the page does not exist and links to the last page (45 chapters = 3 pages), keeping the filters', async () => {
    render(remote(i18n, '/chapters?hledat=kost&strana=9'));
    expect(await screen.findByText(i18n.t('chapters:list.pastEnd.title'))).toBeTruthy();
    expect(screen.queryByText(i18n.t('chapters:list.empty.title'))).toBeNull();
    const link = screen.getByRole('link', { name: i18n.t('chapters:list.pastEnd.link', { page: 3 }) });
    expect(link.getAttribute('href')).toBe('/chapters?hledat=kost&strana=3');
  });
});
