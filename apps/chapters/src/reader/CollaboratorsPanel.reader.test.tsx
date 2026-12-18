// @vitest-environment jsdom
// ADR 0010 R103 (#393) in the reader: the owner (and the admin) get the "Spolupracovníci" panel next to "Zpřístupnění";
// a collaborator gets only the line that the chapter is shared with her, never the list (T-B9-12); another teacher
// gets neither.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth, tokensFor } from '../test/auth';
import { loadI18n, remote } from '../test/render';

const base = {
  id: 'c1',
  name: 'Stehenní kost',
  version: 5,
  state: 'published',
  creatorId: 'dana-sub',
  creatorName: 'Dana Učitelová',
  modelIds: [],
  content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
};
let chapter: Record<string, unknown>;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  const key = `${init?.method ?? 'GET'} ${url.pathname}`;
  if (key === 'GET /api/chapters/c1') return json(chapter);
  if (key === 'GET /api/chapters/c1/access-grants') return json([]);
  if (key === 'GET /api/chapters/c1/collaborators') return json({ elements: [] });
  return json({ type: 'about:blank', title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(tokensFor('alice-sub', ['student', 'teacher'], 'alice')).restore();
  i18n = await loadI18n();
  vi.stubGlobal('fetch', fetchSpy);
}, 60_000);
afterEach(() => {
  cleanup();
  fetchSpy.mockClear();
});
const collaborators = (key: string) => i18n.t(`access:collaborators.${key}`);
const asked = () => fetchSpy.mock.calls.map(([u]) => new URL(String(u), 'https://app').pathname);

describe('the reader and the collaborators of a chapter', () => {
  it('the owner gets the panel', async () => {
    chapter = { ...base, ownerId: 'alice-sub', myRight: 'owner' };
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('heading', { name: collaborators('title') })).toBeTruthy();
    expect(await screen.findByText(collaborators('empty'))).toBeTruthy();
  });

  it('a collaborator gets the line "sdílí", no panel and no request for the list', async () => {
    chapter = { ...base, ownerId: 'dana-sub', myRight: 'share' };
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByText(i18n.t('chapters:reader.sharedBy', { name: 'Dana Učitelová' }))).toBeTruthy();
    expect(screen.queryByRole('heading', { name: collaborators('title') })).toBeNull();
    expect(asked()).not.toContain('/api/chapters/c1/collaborators');
    // `share` is no right to edit (R106): no Upravit.
    expect(screen.queryByRole('link', { name: i18n.t('chapters:reader.edit') })).toBeNull();
  });

  it('a co-author (edit, #394) gets the line, the list read-only (O6) and Upravit, but no access or reach panel', async () => {
    chapter = { ...base, ownerId: 'dana-sub', myRight: 'edit' };
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByText(collaborators('readOnly'))).toBeTruthy();
    expect(screen.getByText(i18n.t('chapters:reader.sharedBy', { name: 'Dana Učitelová' }))).toBeTruthy();
    expect(screen.getByRole('link', { name: i18n.t('chapters:reader.edit') })).toBeTruthy();
    expect(screen.queryByRole('button', { name: collaborators('add') })).toBeNull();
    expect(asked()).not.toContain('/api/chapters/c1/access-grants');
    expect(asked()).not.toContain('/api/chapters/c1/reach');
  });

  it('another teacher gets neither', async () => {
    chapter = { ...base, ownerId: 'dana-sub', myRight: null };
    render(remote(i18n, '/chapters/c1'));
    expect(await screen.findByRole('heading', { name: 'Stehenní kost' })).toBeTruthy();
    expect(screen.queryByText(i18n.t('chapters:reader.sharedBy', { name: 'Dana Učitelová' }))).toBeNull();
    expect(screen.queryByText(i18n.t('chapters:reader.shared'))).toBeNull();
    expect(screen.queryByRole('heading', { name: collaborators('title') })).toBeNull();
  });
});
