import { describe, expect, it } from 'vitest';
import { createIndexedDbStore } from '../../src/local-draft/store';

/** A request that succeeds on the next tick. */
function done<T>(result: T) {
  const req = { result, onsuccess: null as null | (() => void) };
  queueMicrotask(() => queueMicrotask(() => req.onsuccess?.()));
  return req;
}

/** A store of one write transaction that ends as `end`, once the write is committed. */
function fake(end: 'complete' | 'abort') {
  const log: string[] = [];
  const transaction = {
    error: end === 'abort' ? new DOMException('full', 'QuotaExceededError') : null,
    oncomplete: null as null | (() => void),
    onabort: null as null | (() => void),
    commit: () => {
      log.push('commit');
      queueMicrotask(() => (end === 'abort' ? transaction.onabort?.() : transaction.oncomplete?.()));
    },
    objectStore: () => ({ transaction, put: () => log.push('put') }),
  };
  const factory = { open: () => done({ transaction: () => transaction }) } as unknown as IDBFactory;
  const put = () => createIndexedDbStore(factory).put('k', { baseVersion: null, savedAt: 1, body: {} });
  return { log, put };
}

describe('createIndexedDbStore (#715)', () => {
  it('commits a write at once: a page that is being left does not get to say that nothing follows', async () => {
    const { log, put } = fake('complete');
    await put();
    expect(log).toEqual(['put', 'commit']);
  });

  it('a write whose transaction is aborted has failed', async () => {
    await expect(fake('abort').put()).rejects.toThrow('full');
  });
});
