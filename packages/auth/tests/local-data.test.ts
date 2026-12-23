import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearLocalData,
  CLEAR_LOCAL_DATA_TIMEOUT_MS,
  findQueuedAnswers,
  LOCAL_DATABASES,
  QUEUED_ANSWERS_TIMEOUT_MS,
} from '../src/local-data';

type Outcome = 'success' | 'error' | 'blocked' | 'hang' | 'throw';

/** An IDBFactory stand-in: each deleteDatabase finishes the way `outcomes` says (asynchronously, like the browser). */
function fakeIdb(outcomes: Record<string, Outcome>) {
  const deleted: string[] = [];
  const deleteDatabase = vi.fn((name: string) => {
    const outcome = outcomes[name] ?? 'success';
    if (outcome === 'throw') throw new DOMException('denied', 'SecurityError');
    const request = {} as IDBOpenDBRequest;
    if (outcome !== 'hang') {
      queueMicrotask(() => {
        if (outcome === 'success') deleted.push(name);
        const handler = { success: request.onsuccess, error: request.onerror, blocked: request.onblocked }[outcome];
        (handler as ((e: Event) => void) | null)?.(new Event(outcome));
      });
    }
    return request;
  });
  return { idb: { deleteDatabase }, deleted };
}

afterEach(() => vi.useRealTimers());

describe('local data of the signed-in user (S9)', () => {
  it('S9: the drafts (R57) and the offline queue of answers (R65) are both on the list', () => {
    expect(LOCAL_DATABASES).toEqual(['mish-attempts', 'mish-drafts']);
  });

  it('S9: deletes every database of the list', async () => {
    const { idb, deleted } = fakeIdb({});
    await clearLocalData(idb);
    expect(deleted).toEqual([...LOCAL_DATABASES]);
  });

  it('S9: an error, a blocked deletion or storage that throws never rejects', async () => {
    const { idb } = fakeIdb({ 'mish-attempts': 'blocked', 'mish-drafts': 'error' });
    await expect(clearLocalData(idb)).resolves.toBeUndefined();
    const throwing = fakeIdb({ 'mish-attempts': 'throw' });
    await expect(clearLocalData(throwing.idb)).resolves.toBeUndefined();
    expect(throwing.idb.deleteDatabase).toHaveBeenCalledTimes(LOCAL_DATABASES.length);
  });

  it('S9: a deletion that never finishes holds the sign-out for at most the timeout', async () => {
    vi.useFakeTimers();
    const { idb } = fakeIdb({ 'mish-drafts': 'hang' });
    let done = false;
    void clearLocalData(idb).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(CLEAR_LOCAL_DATA_TIMEOUT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
  });

  it('S9: a blocked deletion (another tab holds the database) resolves at once, not only at the timeout', async () => {
    vi.useFakeTimers();
    const { idb } = fakeIdb({ 'mish-attempts': 'blocked', 'mish-drafts': 'blocked' });
    let done = false;
    void clearLocalData(idb).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
  });

  it('S9 (DEVCR MAJOR-1): reading indexedDB itself throws (storage denied, sandbox) – resolves, never throws', async () => {
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get: () => {
        throw new DOMException('denied', 'SecurityError');
      },
    });
    try {
      await expect(clearLocalData()).resolves.toBeUndefined();
    } finally {
      delete (globalThis as { indexedDB?: unknown }).indexedDB;
    }
  });

  it('S9: no IndexedDB at all (old browser, test page) is nothing to do', async () => {
    await expect(clearLocalData(undefined)).resolves.toBeUndefined();
  });
});

// The quiz answers that wait in the browser for the server (R65), read at the click on "Odhlásit se" (NAV-006): the
// sign-out deletes them.
const NOW = Date.parse('2026-12-23T10:00:00Z');
const record = (over: Record<string, unknown> = {}) => ({
  key: 'alice:a1:t1',
  userId: 'alice',
  attemptId: 'a1',
  tabId: 't1',
  quizId: 'quiz1',
  deadline: null,
  skewMs: 0,
  updatedAt: NOW - 60_000,
  entries: { q1: { seq: 1, answer: { type: 'SINGLE_CHOICE', itemId: 'a' } } },
  ...over,
});

/** IndexedDB as far as the read uses it; `records` undefined = the database does not exist. */
function fakeQueueDb(records: unknown[] | undefined) {
  const state = { created: false, closed: 0 };
  const later = (fn: () => void) => queueMicrotask(fn);
  const open = vi.fn((_name: string) => {
    const request: Record<string, unknown> = {};
    const call = (name: string) => (request[name] as (() => void) | undefined)?.();
    later(() => {
      const db = {
        objectStoreNames: { contains: () => true },
        transaction: () => ({
          objectStore: () => ({
            getAll: () => {
              const all: Record<string, unknown> = { result: records };
              later(() => (all['onsuccess'] as () => void)());
              return all;
            },
          }),
        }),
        close: () => void state.closed++,
      };
      if (records === undefined) {
        let aborted = false;
        request['transaction'] = { abort: () => void (aborted = true) };
        call('onupgradeneeded');
        if (aborted) return call('onerror');
        state.created = true;
      }
      request['result'] = db;
      call('onsuccess');
    });
    return request;
  });
  return { idb: { open } as unknown as IDBFactory, open, state };
}

const find = (records: unknown[] | undefined, userId = 'alice') =>
  findQueuedAnswers(userId, fakeQueueDb(records).idb, () => NOW);

describe('answers waiting for the server', () => {
  it("finds this person's, and says whether the attempt has a time limit", async () => {
    const { idb, open, state } = fakeQueueDb([record()]);
    expect(await findQueuedAnswers('alice', idb, () => NOW)).toEqual({ timed: false });
    expect(open).toHaveBeenCalledExactlyOnceWith('mish-attempts');
    expect(state.closed).toBe(1);
    expect(await find([record({ deadline: '2026-12-23T10:10:00Z' })])).toEqual({ timed: true });
  });

  it.each([
    ["another person's", record({ userId: 'bob' })],
    ['none left in the record', record({ entries: {} })],
    ['past the deadline and its tolerance', record({ deadline: '2026-12-23T09:59:00Z' })],
    ['past the deadline by the server clock', record({ deadline: '2026-12-23T10:05:00Z', skewMs: 600_000 })],
    ['older than a day', record({ updatedAt: NOW - 25 * 3_600_000 })],
    ['of a closed attempt', record({ closed: true })],
    ['broken', { userId: 'alice' }],
  ])('not %s', async (_name, stored) => {
    expect(await find([stored])).toBeNull();
  });

  it('an attempt closed by the record of one tab counts in none', async () => {
    expect(await find([record(), record({ key: 'alice:a1:t2', tabId: 't2', closed: true })])).toBeNull();
  });

  it('does not create the database where there is none', async () => {
    const { idb, state } = fakeQueueDb(undefined);
    expect(await findQueuedAnswers('alice', idb, () => NOW)).toBeNull();
    expect(state.created).toBe(false);
  });

  /** An open that fails with `name`; `missing` = the database did not exist, so the upgrade ran first. */
  const failing = (name: string, missing = false) => ({
    open: () => {
      const request: Record<string, unknown> = { error: new DOMException('x', name), transaction: { abort: vi.fn() } };
      queueMicrotask(() => {
        if (missing) (request['onupgradeneeded'] as () => void)();
        (request['onerror'] as () => void)();
      });
      return request;
    },
  });
  const throwing = (name: string) => ({
    open: () => {
      throw new DOMException('denied', name);
    },
  });
  const find1 = (idb: unknown) => findQueuedAnswers('alice', idb as IDBFactory);

  it.each(['SecurityError', 'InvalidStateError'])(
    'storage that is denied altogether (%s, thrown or failed): nothing waits',
    async (name) => {
      expect(await find1(throwing(name))).toBeNull();
      expect(await find1(failing(name))).toBeNull();
    },
  );

  it('a database that did not exist: nothing waits, whatever the error is called', async () => {
    expect(await find1(failing('AbortError', true))).toBeNull();
  });

  it.each(['UnknownError', 'QuotaExceededError', 'AbortError'])(
    'an existing database that does not open (%s): it cannot be told',
    async (name) => {
      expect(await find1(failing(name))).toBe('unknown');
      expect(await find1(throwing(name))).toBe('unknown');
    },
  );

  it('a database that cannot be read: it cannot be told', async () => {
    const db = {
      objectStoreNames: { contains: () => true },
      transaction: () => {
        throw new DOMException('gone', 'UnknownError');
      },
      close: vi.fn(),
    };
    const open = () => {
      const request: { result: unknown; onsuccess?: () => void } = { result: db };
      queueMicrotask(() => request.onsuccess?.());
      return request;
    };
    expect(await findQueuedAnswers('alice', { open } as unknown as IDBFactory)).toBe('unknown');
    expect(db.close).toHaveBeenCalled();
  });

  it('storage that does not answer within a second: it cannot be told', async () => {
    vi.useFakeTimers();
    const hangs = { open: () => ({}) } as unknown as IDBFactory;
    const found = findQueuedAnswers('alice', hangs);
    await vi.advanceTimersByTimeAsync(QUEUED_ANSWERS_TIMEOUT_MS);
    expect(await found).toBe('unknown');
    expect(QUEUED_ANSWERS_TIMEOUT_MS).toBe(1_000);
  });
});
