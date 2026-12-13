// @vitest-environment jsdom
// AN-027 in the chapter detail: "Dosah kapitoly" is offered to the owner teacher (and the admin) only. Another teacher
// never gets it and the page never asks for the reach (hiding is not protection, the API answers 403 anyway; this is only
// that nothing is offered or fetched).
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

let ownerId = 'dana-sub';
const chapter = () => ({
  id: 'c1',
  name: 'Stehenní kost',
  version: 5,
  state: 'published',
  ownerId,
  modelIds: [],
  content: { blocks: [] },
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL) => {
  const url = new URL(String(input), 'https://app');
  if (url.pathname === '/api/chapters/c1') return json(chapter());
  if (url.pathname === '/api/analytics/chapters/c1/reach')
    return json({ chapterId: 'c1', learnerCount: null, sufficient: false, subchapters: [] });
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
beforeEach(async () => {
  await fakeAuth(tokensFor('dana-sub', ['student', 'teacher'], 'dana')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
  fetchSpy.mockClear();
}, 60_000);
afterEach(() => cleanup());
const reachCalls = () => fetchSpy.mock.calls.filter(([u]) => String(u).includes('/reach')).length;

async function open() {
  render(remote(i18n, '/chapters/c1'));
  await screen.findByRole('heading', { name: 'Stehenní kost' });
}

describe('who gets "Dosah kapitoly" (a teacher: the owner, not another teacher)', () => {
  it('the owner teacher does, and the reach is fetched', async () => {
    ownerId = 'dana-sub';
    await open();
    expect(await screen.findByRole('heading', { level: 2, name: i18n.t('analytics:reach.title') })).toBeTruthy();
    expect(reachCalls()).toBe(1);
  });

  it('another teacher does not (their chapter is readable, its analytics is not), and nothing is fetched', async () => {
    ownerId = 'alice-sub';
    await open();
    expect(screen.queryByRole('heading', { name: i18n.t('analytics:reach.title') })).toBeNull();
    expect(reachCalls()).toBe(0);
  });
});
