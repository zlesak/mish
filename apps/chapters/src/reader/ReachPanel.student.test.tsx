// @vitest-environment jsdom
// AN-027: a student reading a chapter never gets "Dosah kapitoly" and the page never asks for the reach (hiding is not
// protection, the API answers 403 ROLE_REQUIRED anyway; this is only that nothing is offered or fetched).
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

const chapter = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 5,
  state: 'published',
  ownerId: 'alice-sub',
  modelIds: [],
  content: { blocks: [] },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/chapters/c1') return json(chapter);
  if (url.pathname === '/api/analytics/chapters/c1/reach')
    return json({ chapterId: 'c1', learnerCount: null, sufficient: false, subchapters: [] });
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
beforeEach(async () => {
  await fakeAuth(tokensFor('erik-sub', ['student'], 'erik')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
  fetchSpy.mockClear();
}, 60_000);
afterEach(() => cleanup());
const reachCalls = () => fetchSpy.mock.calls.filter(([u]) => String(u).includes('/reach')).length;

describe('a student in the chapter detail', () => {
  it('sees the chapter but no "Dosah kapitoly", and no reach request is made', async () => {
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('heading', { name: 'Stehenní kost' });
    expect(screen.queryByRole('heading', { name: i18n.t('analytics:reach.title') })).toBeNull();
    expect(reachCalls()).toBe(0);
  });
});
