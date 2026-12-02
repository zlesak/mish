// What the review follow-ups of v1.1 (zlesak/mish#234) changed behind nginx, checked through the real gateway:
// a chapter image carries X-Content-Type-Options once (nginx drops the app's copy, DEVCR-V11-5), and a chapter save
// over 2 MiB is answered by nginx with the chapter's own problem, CHAPTER_TOO_LARGE, not the generic file text.
import { expect, test } from '@playwright/test';
import { apiAs } from '../lib/api';
import { createOwnChapter, deleteChapters, type OwnChapter } from '../lib/editor';
import { makePng } from '../lib/png';

let own: OwnChapter;
test.beforeEach(async () => {
  own = await createOwnChapter(`Brána #234 (e2e) ${Date.now().toString(36)}`);
});
test.afterEach(async () => {
  if (own) await deleteChapters([own.id]);
});

test(
  '#234: a chapter image is served with exactly one X-Content-Type-Options: nosniff',
  { tag: ['@chapters', '@stack'] },
  async () => {
    const api = await apiAs('alice');
    try {
      const uploaded = await api.post('/api/chapters/images', {
        multipart: { file: { name: 'a.png', mimeType: 'application/octet-stream', buffer: makePng(8, 6) } },
      });
      expect(uploaded.status(), await uploaded.text()).toBe(201);
      const { imageId } = (await uploaded.json()) as { imageId: string };
      const served = await api.get(`/api/chapters/images/${imageId}`);
      expect(served.status()).toBe(200);
      const values = served.headersArray().filter((h) => h.name.toLowerCase() === 'x-content-type-options');
      expect(values.map((h) => h.value)).toEqual(['nosniff']);
      // A JSON answer of the API too.
      const json = await api.get(`/api/chapters/${own.id}`);
      expect(json.headersArray().filter((h) => h.name.toLowerCase() === 'x-content-type-options')).toHaveLength(1);
    } finally {
      await api.dispose();
    }
  },
);

test(
  'CH-033 (#234): a chapter save over 2 MiB → nginx 413 problem+json CHAPTER_TOO_LARGE with maxMegabytes',
  { tag: ['@chapters', '@stack'] },
  async () => {
    const api = await apiAs('alice');
    try {
      const current = (await (await api.get(`/api/chapters/${own.id}`)).json()) as Record<string, unknown>;
      const blocks = Array.from({ length: 50 }, (_, i) => ({
        id: `c${i}`,
        type: 'code',
        data: { code: 'x'.repeat(50_000) },
      }));
      const res = await api.put(`/api/chapters/${own.id}`, {
        data: { ...current, content: { blocks } },
      });
      expect(res.status()).toBe(413);
      expect(res.headers()['content-type']).toMatch(/^application\/problem\+json/);
      expect(await res.json()).toEqual({
        type: '/problems/chapter-too-large',
        title: 'Chapter too large',
        status: 413,
        code: 'CHAPTER_TOO_LARGE',
        params: { maxMegabytes: 2 },
      });
    } finally {
      await api.dispose();
    }
  },
);
