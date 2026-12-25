import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authFetch = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>();
vi.mock('@mish/auth', () => ({ authFetch: (input: RequestInfo | URL, init?: RequestInit) => authFetch(input, init) }));
const { apiFetch } = await import('../src/fetcher');
const { ApiError, isApiError } = await import('../src/problem');
const { getQuiz } = await import('../src/generated/quizzes');
const { downloadModelPicture } = await import('../src/generated/models');

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

beforeEach(() => authFetch.mockReset());
afterEach(() => vi.restoreAllMocks());

describe('apiFetch (orval mutator)', () => {
  it('generated functions go through authFetch under /api and return the body', async () => {
    authFetch.mockResolvedValueOnce(json({ id: 'q1', questions: [] }));
    await expect(getQuiz('q1')).resolves.toEqual({ id: 'q1', questions: [] });
    const [url, init] = authFetch.mock.calls[0]!;
    expect(url).toBe('/api/quizzes/q1');
    expect(init?.method).toBe('GET');
    expect(new Headers(init?.headers).get('accept')).toContain('application/json');
  });

  it('a problem+json error becomes ApiError with code, params and the correlation id', async () => {
    authFetch.mockResolvedValueOnce(
      json(
        {
          type: '/problems/stale-update',
          title: 'Stale update',
          status: 409,
          code: 'VERSION_CONFLICT',
          params: { currentVersion: 7 },
        },
        409,
        { 'X-Request-Id': 'req-9' },
      ),
    );
    const error = await apiFetch('/api/chapters/c1', { method: 'PUT', body: '{}' }).catch((e: unknown) => e);
    expect(isApiError(error)).toBe(true);
    expect(error).toMatchObject({
      status: 409,
      code: 'VERSION_CONFLICT',
      params: { currentVersion: 7 },
      instance: 'req-9',
    });
    expect(new Headers(authFetch.mock.calls[0]![1]?.headers).get('content-type')).toBe('application/json');
  });

  it('JWKS outage (503 SERVICE_UNAVAILABLE) stays an outage, not a sign-out', async () => {
    authFetch.mockResolvedValueOnce(
      json({ type: 'about:blank', title: 'Service unavailable', status: 503, code: 'SERVICE_UNAVAILABLE' }, 503),
    );
    await expect(apiFetch('/api/quizzes', { method: 'GET' })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });

  it.each([
    [502, 'SERVICE_UNAVAILABLE'],
    [503, 'SERVICE_UNAVAILABLE'],
    [504, 'SERVICE_UNAVAILABLE'],
    [401, 'UNAUTHENTICATED'],
    [500, 'INTERNAL_ERROR'],
  ])('a %i without a problem body (gateway page) gets %s', async (status, code) => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    authFetch.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status }));
    const error = await apiFetch('/api/x', { method: 'GET' }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status, code });
  });

  it('204 → undefined', async () => {
    authFetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await expect(apiFetch('/api/models/m1', { method: 'DELETE' })).resolves.toBeUndefined();
  });
});

describe('apiFetch: an answer that is a file', () => {
  // Every byte value: not valid UTF-8, so a body read as text would not come back the same.
  const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
  const file = (type: string, body: BodyInit = bytes) => new Response(body, { headers: { 'Content-Type': type } });

  it.each(['image/webp', 'image/png', 'image/svg+xml', 'application/octet-stream', 'model/gltf-binary'])(
    '%s comes as a Blob with the bytes unchanged',
    async (type) => {
      authFetch.mockResolvedValueOnce(file(type));
      const blob = await downloadModelPicture('m1', 'p1');
      expect(blob).toBeInstanceOf(Blob);
      expect(blob.type).toBe(type);
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
    },
  );

  it.each(['text/csv; charset=utf-8', 'text/plain', 'text/event-stream'])('%s stays a string', async (type) => {
    authFetch.mockResolvedValueOnce(file(type, '#ff0000;Hlavice\n'));
    await expect(apiFetch('/api/x', { method: 'GET' })).resolves.toBe('#ff0000;Hlavice\n');
  });

  it.each(['image/webp', 'text/csv', 'application/json'])(
    'a %s answer cut off on the way is marked as a failed request',
    async (type) => {
      const cut = new ReadableStream({
        start(controller) {
          controller.enqueue(bytes);
          controller.error(new TypeError('network error'));
        },
      });
      authFetch.mockResolvedValueOnce(file(type, cut));
      await expect(apiFetch('/api/x', { method: 'GET' })).rejects.toMatchObject({ network: true });
    },
  );
});
