// Default response headers of the API through the real gateway (zlesak/mish#367): a JSON answer and a problem+json
// answer of the app carry Cache-Control: no-store, an operation with its own policy keeps it, and no answer names the
// framework (X-Powered-By). Only answers of the app itself: answers nginx writes on its own (rate limits, its 401/413
// in front of the chapter and upload locations) are the gateway's business, except that each names its request (#993).
import { randomUUID } from 'node:crypto';
import { expect, test, type APIResponse } from '@playwright/test';
import { apiAs } from '../lib/api';

function expectApiDefaults(response: APIResponse, cacheControl = 'no-store') {
  const headers = response.headersArray();
  const values = (name: string) => headers.filter((h) => h.name.toLowerCase() === name).map((h) => h.value);
  expect(values('cache-control'), response.url()).toEqual([cacheControl]);
  expect(values('x-powered-by'), response.url()).toEqual([]);
}

test(
  '#367: API JSON and problem+json answers are no-store, own cache policies are kept, no X-Powered-By',
  { tag: ['@platform', '@stack'] },
  async ({ request }) => {
    // Anonymous: the public liveness answer, a problem from the guard and one for an unknown route.
    const health = await request.get('/api/health');
    expect(health.status()).toBe(200);
    expect(health.headers()['content-type']).toMatch(/^application\/json/);
    expectApiDefaults(health);
    for (const [path, status] of [
      ['/api/quizzes', 401],
      ['/api/nothing-here-367', 404],
    ] as const) {
      const problem = await request.get(path);
      expect(problem.status(), path).toBe(status);
      expect(problem.headers()['content-type'], path).toMatch(/^application\/problem\+json/);
      expectApiDefaults(problem);
    }
    // Public operations with their own short shared cache keep it.
    expectApiDefaults(await request.get('/api/flags'), 'public, max-age=60');

    // Signed in: an ordinary JSON list and a problem of the guard.
    const alice = await apiAs('alice');
    const bart = await apiAs('bart');
    try {
      const list = await alice.get('/api/quizzes');
      expect(list.status()).toBe(200);
      expect(list.headers()['content-type']).toMatch(/^application\/json/);
      expectApiDefaults(list);
      // A student may not start a research export: refused on the role, before the body or the key is looked at.
      const forbidden = await bart.post('/api/analytics/exports', {
        headers: { 'Idempotency-Key': randomUUID() },
        data: {},
      });
      expect(forbidden.status()).toBe(403);
      expect(((await forbidden.json()) as { code: string }).code).toBe('ROLE_REQUIRED');
      expect(forbidden.headers()['content-type']).toMatch(/^application\/problem\+json/);
      expectApiDefaults(forbidden);
    } finally {
      await alice.dispose();
      await bart.dispose();
    }
  },
);

test(
  '#993: an answer of the app names its own request, one the gateway writes itself the gateway’s',
  { tag: ['@platform', '@stack'] },
  async ({ request }) => {
    const ids = (response: APIResponse) =>
      response
        .headersArray()
        .filter((h) => h.name.toLowerCase() === 'x-request-id')
        .map((h) => h.value);
    const app = await request.get('/api/health', { headers: { 'X-Request-Id': 'e2e-993' } });
    expect(ids(app)).toEqual(['e2e-993']);
    // Refused by nginx in front of the location, without Authorization: the app never sees it.
    const gateway = await request.post('/api/chapters/images', { data: 'x' });
    expect(gateway.status()).toBe(401);
    expect(ids(gateway)).toEqual([expect.stringMatching(/^[0-9a-f]{32}$/)]);
  },
);
