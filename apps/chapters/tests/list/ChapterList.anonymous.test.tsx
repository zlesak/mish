// @vitest-environment jsdom
// One persona per file: @mish/auth is configured once per page (module), like in the shell.
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth } from '../auth';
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
const fetchSpy = vi.fn(async (input: RequestInfo | URL) =>
  new URL(String(input), 'https://app').pathname === '/api/models/batch'
    ? json([{ id: 'm1', name: 'Femur' }])
    : json(page),
);

beforeAll(async () => {
  i18n = await loadI18n();
  // The listing is a lazy chunk; loaded here once, so the tests' waits measure the page, not the module import.
  await import('../../src/list/ChapterList');
  await import('../../src/reader/ChapterReader');
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
  localStorage.clear();
});

describe('chapters listing for an anonymous visitor', () => {
  let auth: ReturnType<typeof fakeAuth>;
  beforeAll(async () => {
    auth = fakeAuth(null);
    await auth.restore();
  });

  it('the sign-in button: a sign-in that does not start goes to /sign-in, which says so', async () => {
    window.history.pushState(null, '', '/chapters');
    auth.port.signinUrl.mockRejectedValueOnce(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    render(remote(i18n, '/chapters'));
    await userEvent.click(await screen.findByRole('button', { name: i18n.t('signIn.button', { ns: 'chapters' }) }));
    await vi.waitFor(() => expect(auth.navigate).toHaveBeenLastCalledWith('/sign-in?return=%2Fchapters'));
  });

  it('h1 and a sign-in notice, and no request to the API', async () => {
    render(remote(i18n, '/chapters'));
    expect(await screen.findByText(i18n.t('chapters:signIn.title'))).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(i18n.t('chapters:page.title'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('the reader for an anonymous visitor: its own h1 (not the listing title, #39), no request', async () => {
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByText(i18n.t('chapters:signIn.title'))).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(i18n.t('chapters:reader.title'));
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
