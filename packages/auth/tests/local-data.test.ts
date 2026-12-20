import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearLocalData, CLEAR_LOCAL_DATA_TIMEOUT_MS, LOCAL_DATABASES } from '../src/local-data';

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
