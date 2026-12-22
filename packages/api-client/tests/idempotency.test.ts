import { describe, expect, it } from 'vitest';
import { createIdempotencyKey } from '../src/idempotency';
import { ApiError } from '../src/problem';

const refusal = (status: number, code: string) => new ApiError({ type: 'about:blank', title: code, status, code });

describe('the Idempotency-Key of a create (#524)', () => {
  it('the same request keeps its key, a changed one gets a new key', () => {
    const key = createIdempotencyKey();
    const first = key.keyFor({ name: 'a' });
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(key.keyFor({ name: 'a' })).toBe(first);
    expect(key.keyFor({ name: 'b' })).not.toBe(first);
  });

  it('after the create is done, the same request is a new create', () => {
    const key = createIdempotencyKey();
    const first = key.keyFor({ name: 'a' });
    key.done();
    expect(key.keyFor({ name: 'a' })).not.toBe(first);
  });

  it('a lost answer or a refusal keeps the key; IDEMPOTENCY_KEY_MISMATCH gives it up', () => {
    const key = createIdempotencyKey();
    const first = key.keyFor({ name: 'a' });
    for (const error of [new TypeError('Failed to fetch'), refusal(422, 'VALIDATION_FAILED')]) {
      key.failed(error);
      expect(key.keyFor({ name: 'a' })).toBe(first);
    }
    key.failed(refusal(422, 'IDEMPOTENCY_KEY_MISMATCH'));
    expect(key.keyFor({ name: 'a' })).not.toBe(first);
  });
});
