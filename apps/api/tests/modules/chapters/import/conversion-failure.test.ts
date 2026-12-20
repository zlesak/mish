import { MongoNetworkError, MongoServerSelectionError } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { conversionFailure } from '../../../../src/modules/chapters/import/import.service';
import { ArchiveRejectedError } from '../../../../src/modules/chapters/import/limits';

// F6 / MINOR-1 (DEVCR-M2-11): after VIRUS_SCAN a conversion failure is final (deterministic in the archive); only the
// operation's own abort (cancel, job timeout, shutdown) keeps the queue's retry semantics.
describe('conversionFailure', () => {
  const none = { cancelled: false, deadline: false };
  it('a refused archive → ARCHIVE_REJECTED with its reason', () => {
    expect(conversionFailure(new ArchiveRejectedError('unsafePath', 'x'), none)).toEqual({
      code: 'ARCHIVE_REJECTED',
      params: { reason: 'unsafePath' },
    });
  });
  it('the conversion deadline → ARCHIVE_REJECTED tooComplex', () => {
    expect(
      conversionFailure(new DOMException('timeout', 'TimeoutError'), { cancelled: false, deadline: true }),
    ).toEqual({
      code: 'ARCHIVE_REJECTED',
      params: { reason: 'tooComplex' },
    });
  });
  it('any other error (RangeError, stack overflow, a bug) → final INTERNAL_ERROR, not retried', () => {
    expect(conversionFailure(new RangeError('Maximum call stack size exceeded'), none)).toEqual({
      code: 'INTERNAL_ERROR',
    });
  });
  it('a Mongo network error (transient storage) → null: rethrown, the queue retries (DEVCR-M2-11 r2)', () => {
    expect(conversionFailure(new MongoNetworkError('connection reset'), none)).toBeNull();
  });
  it('a server-selection timeout (primary election) is transient too → null (DEVCR-M3-3 NIT-4)', () => {
    expect(
      conversionFailure(new MongoServerSelectionError('no primary', { servers: new Map() } as never), none),
    ).toBeNull();
  });
  it('the retryable-read label counts as network too', () => {
    const e = Object.assign(new Error('read failed'), { hasErrorLabel: (l: string) => l === 'RetryableReadError' });
    expect(conversionFailure(e, none)).toBeNull();
  });
  it('the operation itself was aborted (cancel, job timeout, shutdown) → null: rethrown as before', () => {
    expect(conversionFailure(new Error('aborted'), { cancelled: true, deadline: false })).toBeNull();
    expect(
      conversionFailure(new ArchiveRejectedError('tooLarge', 'x'), { cancelled: true, deadline: true }),
    ).toBeNull();
  });
});
