import { describe, expect, it } from 'vitest';
import { ApiError } from '@mish/api-client';
import { retryUnlessRefused } from './problem';

const problem = (status: number) => new ApiError({ type: 'about:blank', title: 'x', status, code: 'X' });

describe('retryUnlessRefused (#391)', () => {
  it.each([
    ['400 invalid request', false, problem(400)],
    ['401 (auth already waited through the re-login)', false, problem(401)],
    ['403', false, problem(403)],
    ['404', false, problem(404)],
    ['408 timeout', true, problem(408)],
    ['429 too many requests', true, problem(429)],
    ['500', true, problem(500)],
    ['503', true, problem(503)],
    ['a network error', true, new TypeError('Failed to fetch')],
  ])('%s: retried = %s (on the first failure)', (_, retried, error) => {
    expect(retryUnlessRefused(0, error)).toBe(retried);
  });

  it('a retryable error keeps TanStack’s default of 3 retries', () => {
    for (const error of [problem(500), problem(429), new TypeError('Failed to fetch')]) {
      expect([0, 1, 2, 3].map((count) => retryUnlessRefused(count, error))).toEqual([true, true, true, false]);
    }
  });
});
