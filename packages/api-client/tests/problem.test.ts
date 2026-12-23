import { describe, expect, it } from 'vitest';
import { ApiError, failureOutcome } from '../src';

const answered = (status: number) => new ApiError({ type: 'about:blank', title: 'x', status, code: 'X' });

describe('failureOutcome (#616)', () => {
  it.each([400, 403, 404, 409, 422, 429])('%i: refused, nothing changed', (status) => {
    expect(failureOutcome(answered(status))).toBe('refused');
  });

  it.each([408, 500, 503])('%i: unanswered, it may have happened', (status) => {
    expect(failureOutcome(answered(status))).toBe('unanswered');
  });

  it('a lost request: unanswered', () => {
    expect(failureOutcome(new TypeError('Failed to fetch'))).toBe('unanswered');
  });

  it('the session ended (401, or someone else signed in): nothing to say', () => {
    expect(failureOutcome(answered(401))).toBeNull();
    expect(failureOutcome(Object.assign(new Error('x'), { name: 'SessionUserChangedError' }))).toBeNull();
  });
});
