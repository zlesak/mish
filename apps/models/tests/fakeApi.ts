// A fake models API for the detail's component tests (fetch level, so the real generated client and @mish/auth run).
import { vi } from 'vitest';

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });

export function fakeApi(routes: Record<string, (url: URL) => Response | Promise<Response>>) {
  const api = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'https://app');
    const answer = routes[`${init?.method ?? 'GET'} ${url.pathname}`];
    return answer ? answer(url) : json({ type: 'x', title: 'x', status: 404, code: 'NOT_FOUND' }, 404);
  });
  const calls = (method: string, path: string) =>
    api.mock.calls.filter(
      ([u, init]) => (init?.method ?? 'GET') === method && new URL(String(u), 'https://app').pathname === path,
    ).length;
  return { api, calls };
}
