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

describe('createIndexedDbStore: change (#732)', () => {
  /** One transaction over a map: the writes count only when it completes. */
  function fakeChange() {
    const data = new Map<string, unknown>([['a', 1]]);
    const log: string[] = [];
    let modes = 0;
    const transaction = {
      error: null,
      oncomplete: null as null | (() => void),
      onabort: null as null | (() => void),
      abort: () => queueMicrotask(() => transaction.onabort?.()),
      objectStore: () => ({
        transaction,
        get: (key: string) => done(data.get(key)),
        put: (_: unknown, key: string) => {
          log.push(`put ${key}`);
          queueMicrotask(() => transaction.oncomplete?.());
        },
        delete: (key: string) => log.push(`delete ${key}`),
      }),
    };
    const factory = {
      open: () => done({ transaction: () => (modes++, transaction) }),
    } as unknown as IDBFactory;
    return { store: createIndexedDbStore(factory), log, transactions: () => modes };
  }
  const record = { baseVersion: null, savedAt: 1, body: {} };

  it('reads and writes in one transaction', async () => {
    const { store, log, transactions } = fakeChange();
    await store.change(['a', 'b'], ([a, b]) => {
      log.push(`read ${String(a)} ${String(b)}`);
      return [
        ['a', undefined],
        ['b', record],
      ];
    });
    expect(log).toEqual(['read 1 undefined', 'delete a', 'put b']);
    expect(transactions()).toBe(1);
  });

  it('a decision that fails aborts it', async () => {
    const { store } = fakeChange();
    await expect(
      store.change(['a'], () => {
        throw new Error('no');
      }),
    ).rejects.toThrow('no');
  });
});
