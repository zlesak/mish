// @vitest-environment jsdom
// V11-8 (#120, CRS-019): a student reading a chapter never gets the "Zpřístupnění" panel, and the page never asks for the
// grants (hiding is not protection, the API refuses anyway; this is only that nothing is offered or fetched).
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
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
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('erik-sub', ['student'], 'erik')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => cleanup());

describe('a student in the chapter detail', () => {
  it('sees the chapter but no access panel, and no access-grants request is made', async () => {
    render(remote(i18n, '/chapters/c1'));
    await screen.findByRole('heading', { name: 'Stehenní kost' });
    expect(screen.queryByRole('heading', { name: i18n.t('access:title') })).toBeNull();
    expect(fetchSpy.mock.calls.some(([u]) => String(u).includes('access-grants'))).toBe(false);
  });
});
