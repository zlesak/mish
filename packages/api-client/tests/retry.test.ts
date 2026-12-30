import { describe, expect, it } from 'vitest';
import { ApiError } from '../src/problem';
import { queryDefaults, retryPicture, retryUnlessRefused } from '../src/retry';

const problem = (status: number) => new ApiError({ type: 'about:blank', title: 'x', status, code: 'X' });

describe('queryDefaults (#410: the shell QueryClient and the remotes’ test clients)', () => {
  it('queries retry unless refused; mutations keep TanStack’s default (no retry)', () => {
    expect(queryDefaults.queries.retry).toBe(retryUnlessRefused);
    expect('mutations' in queryDefaults).toBe(false);
  });
});

describe('retryUnlessRefused (#391, #410: the default of every query)', () => {
  it.each([
    ['400 invalid request', false, problem(400)],
    ['401 (auth already waited through the re-login)', false, problem(401)],
    ['403', false, problem(403)],
    ['404', false, problem(404)],
    ['409', false, problem(409)],
    ['410', false, problem(410)],
    ['422', false, problem(422)],
    ['408 timeout', true, problem(408)],
    ['429 too many requests', true, problem(429)],
    ['500', true, problem(500)],
    ['502', true, problem(502)],
    ['503', true, problem(503)],
    ['a network error', true, new TypeError('Failed to fetch')],
    ['a bug (any other error)', true, new Error('boom')],
    ['a thrown non-error', true, 'oops'],
  ])('%s: retried = %s (on the first failure)', (_, retried, error) => {
    expect(retryUnlessRefused(0, error)).toBe(retried);
  });

  it('a retryable error keeps TanStack’s default of 3 retries', () => {
    for (const error of [problem(500), problem(408), problem(429), new TypeError('Failed to fetch')]) {
      expect([0, 1, 2, 3].map((count) => retryUnlessRefused(count, error))).toEqual([true, true, true, false]);
    }
  });

  it('a refused request is never retried, whatever the count', () => {
    for (const status of [400, 401, 403, 404]) {
      expect([0, 1, 2, 3].map((count) => retryUnlessRefused(count, problem(status)))).toEqual([
        false,
        false,
        false,
        false,
      ]);
    }
  });

  // The shell's QueryClient runs this rule for the remotes' queries too, and @mish/api-client is not an MF singleton:
  // a remote's ApiError is another class than the shell's copy, so the rule reads the Problem's shape, not the class.
  it('an ApiError of another copy of @mish/api-client (another bundle) is judged by its Problem shape', () => {
    class OtherApiError extends Error {
      readonly status: number;
      readonly code: string;
      constructor(status: number) {
        super(`${status} X`);
        this.status = status;
        this.code = 'X';
      }
    }
    expect(new OtherApiError(404) instanceof ApiError).toBe(false);
    expect(retryUnlessRefused(0, new OtherApiError(404))).toBe(false);
    expect(retryUnlessRefused(0, new OtherApiError(401))).toBe(false);
    expect(retryUnlessRefused(0, new OtherApiError(503))).toBe(true);
    expect(retryUnlessRefused(0, new OtherApiError(429))).toBe(true);
  });

  it('an error with a status but no Problem code (not an API answer) keeps the default retries', () => {
    expect(retryUnlessRefused(0, Object.assign(new Error('x'), { status: 404 }))).toBe(true);
  });
});

describe('retryPicture (#879: a picture is decoration)', () => {
  it('is asked for once more after what may pass, never after a refusal', () => {
    expect([retryPicture(0, problem(500)), retryPicture(1, problem(500))]).toEqual([true, false]);
    expect(retryPicture(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(retryPicture(0, problem(404))).toBe(false);
  });
});
