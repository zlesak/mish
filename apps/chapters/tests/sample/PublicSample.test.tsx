// @vitest-environment jsdom
// CH-078: the public sample for someone without an account: only the public reads, no token, nothing recorded.
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { I18n } from '@mish/i18n';
import { fakeAuth } from '../auth';
import { loadI18n, remote } from '../render';

const viewer = vi.hoisted(() => ({ last: null as null | Record<string, unknown> }));
vi.mock('@mish/3d-viewer', async (original) => ({
  ...(await original<typeof import('@mish/3d-viewer')>()),
  ModelViewer: (props: Record<string, unknown>) => {
    viewer.last = props;
    return null;
  },
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const sample = {
  name: 'Stehenní kost',
  description: 'Popis ukázky',
  content: {
    blocks: [
      { id: 'p1', type: 'paragraph', data: { text: 'Text ukázky, viz <a href="/chapters/jina">jiná kapitola</a>.' } },
      {
        id: 'i1',
        type: 'image',
        data: { file: { imageId: 'img1' }, width: 10, height: 10, alt: 'Obrázek kosti', caption: '' },
      },
    ],
  },
  mainModelId: null,
  subchapterModels: [],
  mainAreas: [],
  models: [],
};

const model = {
  id: 'm1',
  name: 'Femur',
  fileId: 'f1',
  mainTexture: { textureFileId: 't0' },
  otherTextures: [],
  orientation: null,
  origin: { author: 'Anna Autorská', license: 'CC BY 4.0' },
};
let withModel = false;
let available: boolean;
let requests: string[] = [];
const fetchSpy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input), 'https://app');
  requests.push(`${init?.method ?? 'GET'} ${url.pathname}`);
  expect(new Headers(init?.headers).has('Authorization')).toBe(false);
  if (url.pathname === '/api/public-sample/status') return json({ available });
  if (url.pathname === '/api/public-sample')
    return json(withModel ? { ...sample, mainModelId: 'm1', models: [model] } : sample);
  return json({ type: 'about:blank', title: 'x', status: 401, code: 'UNAUTHENTICATED' }, 401);
});

let i18n: I18n;
beforeAll(async () => {
  await fakeAuth(null).restore();
  i18n = await loadI18n();
  await import('../../src/sample/PublicSample');
});
beforeEach(() => {
  available = true;
  withModel = false;
  requests = [];
  fetchSpy.mockClear();
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the public sample page', () => {
  it('shows the text and pictures without a sign-in, says what it is and offers to sign in', async () => {
    render(remote(i18n, '/chapters/sample'));
    await screen.findByRole('heading', { level: 1, name: 'Stehenní kost' });
    expect(screen.getByText(/Text ukázky/)).toBeTruthy();
    expect(screen.getByText(i18n.t('sample.note.title', { ns: 'chapters' }))).toBeTruthy();
    expect(screen.getByRole('button', { name: i18n.t('signIn.button', { ns: 'chapters' }) })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Obrázek kosti' }).getAttribute('src')).toBe(
      '/api/public-sample/images/img1',
    );
    expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(1);
    // Nothing but the public reads: no progress, quizzes, chapter, course or learning event.
    expect(requests).toEqual(['GET /api/public-sample/status', 'GET /api/public-sample']);
  });

  it('gives the viewer the public files and no token, and names the author of the model', async () => {
    withModel = true;
    render(remote(i18n, '/chapters/sample'));
    await waitFor(() => expect(viewer.last).not.toBeNull());
    const shown = viewer.last!['models'] as { url: string; mainTextureUrl: string }[];
    expect(shown.map((m) => [m.url, m.mainTextureUrl])).toEqual([
      ['/api/public-sample/models/m1/files/f1', '/api/public-sample/models/m1/files/t0'],
    ]);
    expect(viewer.last!['getToken']).toBeUndefined();
    expect(document.body.textContent).toContain('Anna Autorská');
  });

  it('is the 404 page without a sample, and does not ask for one', async () => {
    available = false;
    render(remote(i18n, '/chapters/sample'));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('not found'));
    expect(requests).toEqual(['GET /api/public-sample/status']);
  });
});
