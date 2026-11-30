// A fake results API for the component tests of results/ and overview/: `fetch` answers by path, and every request is
// recorded so a test can say what was asked (query parameters included).
import { vi } from 'vitest';

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const problem = (status: number, code: string, params?: Record<string, unknown>) =>
  json({ type: 'about:blank', title: code, status, code, ...(params ? { params } : {}) }, status);

export const page = (elements: unknown[], total = elements.length) => ({ elements, total, page: 0, size: 20 });

export function result(over: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    name: 'Kosti stehna',
    quizId: 'q1',
    attemptId: 'a1',
    attemptNumber: 1,
    userId: 'bart-sub',
    chapterId: 'c1',
    chapterName: 'Dolní končetina',
    completion: 'submitted',
    maxScore: 15,
    totalScore: 9,
    percentage: 60,
    created: '2026-11-26T21:01:00Z',
    version: 1,
    ...over,
  };
}

export type Handler = (url: URL) => Response | Promise<Response>;

/** `fetch` stand-in: `handlers` by pathname (a missing one is 404). */
export function fakeApi(handlers: Record<string, Handler>) {
  const spy = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'https://app');
    const handler = handlers[url.pathname];
    return handler ? handler(url) : problem(404, 'NOT_FOUND');
  });
  const requests = (path: string) =>
    spy.mock.calls.map(([u]) => new URL(String(u), 'https://app')).filter((u) => u.pathname === path);
  return { spy, requests };
}
