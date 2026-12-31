// The local, unsaved version of an editor (R57, #67): an IndexedDB record per (user, kind, entity), so a reload, a crash
// or a closed tab does not lose a chapter or a quiz that was being written. It is a safety net, not a second copy of the
// truth: the server's version wins unless the local one is newer (see `shouldOffer`), and nothing is ever merged.
// A write that fails (quota: a chapter with large images, private window) is only logged, never thrown at the editor.

/** The name the sign-out in `@mish/auth` deletes (V11-3); the shell's tests/auth/localData.test.ts holds the two together. */
export const DRAFT_DB = 'mish-drafts';
const STORE = 'drafts';

/** Drafts older than this are dropped when an editor starts (R57). */
export const MAX_DRAFT_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type DraftKind = 'chapter' | 'quiz';

export interface DraftRecord<T = unknown> {
  /** The server version the draft started from; null for a new entity. */
  baseVersion: number | null;
  /** Epoch milliseconds of the write. */
  savedAt: number;
  body: T;
  /** A create of this new item that has no answer yet; restoring the draft brings it back with the text. */
  create?: unknown;
  /** Written when the author was told the text stays: offered whatever the two clocks say, until the next write. */
  kept?: true;
  /** Set aside by "Obnovit" on this page load, which does not offer it again: that would go round. */
  shelvedOn?: string;
}

/** What a change writes: a record under a key, or undefined to delete it. Applied in order. */
export type DraftWrite = [string, DraftRecord | undefined];

/** The storage behind the hook; IndexedDB in the browser, memory in tests. */
export interface DraftStore {
  get(key: string): Promise<DraftRecord | undefined>;
  put(key: string, record: DraftRecord): Promise<void>;
  delete(key: string): Promise<void>;
  /**
   * Reads `keys` and writes what `decide` makes of their records, all in one transaction: nothing comes between the
   * reading and the writing, and either every write is stored or none.
   */
  change(keys: string[], decide: (records: (DraftRecord | undefined)[]) => DraftWrite[]): Promise<void>;
  keys(): Promise<string[]>;
  /** Reads the records of keys at once (for the purge). */
  entries(): Promise<[string, DraftRecord][]>;
}

/**
 * `${sub}:${kind}:${id|new}`. The user id is part of the key, so another user of the same browser never sees the offer;
 * a key without it would be shared by everybody, so it is refused.
 */
export function draftKey(sub: string | undefined, kind: DraftKind, id?: string | null): string {
  if (!sub) throw new Error('A local draft needs the signed-in user id.');
  return `${sub}:${kind}:${id ? id : 'new'}`;
}

export function createMemoryStore(): DraftStore & { data: Map<string, DraftRecord> } {
  const data = new Map<string, DraftRecord>();
  return {
    data,
    get: async (key) => data.get(key),
    put: async (key, record) => void data.set(key, record),
    delete: async (key) => void data.delete(key),
    change: async (keys, decide) => {
      for (const [key, record] of decide(keys.map((k) => data.get(k)))) {
        if (record) data.set(key, record);
        else data.delete(key);
      }
    },
    keys: async () => [...data.keys()],
    entries: async () => [...data.entries()],
  };
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

export function createIndexedDbStore(factory: IDBFactory): DraftStore {
  let opened: Promise<IDBDatabase> | undefined;
  const open = () =>
    (opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open(DRAFT_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => {
        const db = req.result;
        // A deleted database (sign-out in another tab) must not be held open, and the next call opens it again.
        db.onversionchange = () => {
          db.close();
          opened = undefined;
        };
        resolve(db);
      };
      req.onerror = () => {
        opened = undefined;
        reject(req.error ?? new Error('IndexedDB open failed'));
      };
    }));
  const store = async (mode: IDBTransactionMode) => (await open()).transaction(STORE, mode).objectStore(STORE);
  return {
    get: async (key) => (await request((await store('readonly')).get(key))) as DraftRecord | undefined,
    put: async (key, record) => {
      const s = await store('readwrite');
      const { transaction } = s;
      // Stored once the transaction is complete: a full quota aborts it after the request has succeeded.
      await new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB write aborted'));
        s.put(record, key);
        // #715: asked for while the page is being left, it must not wait for the page to say that nothing follows.
        transaction.commit?.();
      });
    },
    delete: async (key) => void (await request((await store('readwrite')).delete(key))),
    change: async (keys, decide) => {
      const s = await store('readwrite');
      const { transaction } = s;
      await new Promise<void>((resolve, reject) => {
        let failed: unknown;
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(failed ?? transaction.error ?? new Error('IndexedDB write aborted'));
        const records: (DraftRecord | undefined)[] = [];
        let waiting = keys.length;
        keys.forEach((key, i) => {
          const read = s.get(key);
          read.onsuccess = () => {
            records[i] = read.result as DraftRecord | undefined;
            if (--waiting > 0) return;
            try {
              for (const [to, record] of decide(records)) {
                if (record) s.put(record, to);
                else s.delete(to);
              }
            } catch (error) {
              failed = error;
              transaction.abort();
            }
          };
        });
      });
    },
    keys: async () => (await request((await store('readonly')).getAllKeys())).map(String),
    entries: async () => {
      const s = await store('readonly');
      const [keys, values] = await Promise.all([request(s.getAllKeys()), request(s.getAll())]);
      return keys.map((k, i) => [String(k), values[i] as DraftRecord]);
    },
  };
}

/** The browser's store, or undefined where IndexedDB does not exist (the editor then simply has no local draft). */
export function browserStore(): DraftStore | undefined {
  try {
    return typeof indexedDB === 'undefined' ? undefined : createIndexedDbStore(indexedDB);
  } catch {
    return undefined;
  }
}

/**
 * A write refused because no room is left, unlike one the browser does not allow. Current engines name it
 * `QuotaExceededError` (code 22), older Firefox `NS_ERROR_DOM_QUOTA_REACHED` (code 1014).
 */
export function isStorageFull(error: unknown): boolean {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED' || code === 22 || code === 1014;
}

/** Logs the kind of failure only: a draft holds the user's own text, which never goes to a log. */
export function logDraftFailure(action: string, error: unknown): void {
  console.warn(`Local draft: ${action} failed`, error instanceof Error ? error.name : 'error');
}

/**
 * Drops records older than seven days, whoever wrote them. Another user's fresh record stays (#234): it is never offered
 * (the key carries the user id), the sign-out wipe deletes it, and deleting it here would cost that user their work
 * when two people share a browser. Failures are logged and swallowed.
 */
export async function purgeDrafts(store: DraftStore, options: { now: number; maxAgeMs?: number }): Promise<void> {
  try {
    const maxAge = options.maxAgeMs ?? MAX_DRAFT_AGE_MS;
    for (const [key, record] of await store.entries()) {
      if (options.now - record.savedAt > maxAge) await store.delete(key);
    }
  } catch (error) {
    logDraftFailure('purge', error);
  }
}

export interface OfferInput {
  record: DraftRecord;
  /** The server's version and `updated` instant (epoch ms); absent for a new entity. */
  server?: { version: number; updated: number | null };
  /** True when the record's body equals what the editor starts with (nothing to restore). */
  sameAsStart: boolean;
}

/**
 * NAV-007: the offer is made only for a local version newer than the server's (`savedAt` after `updated`), or one
 * started from the version the server still has and different from what the editor shows. An older local version is
 * never offered, whatever it contains.
 */
export function shouldOffer({ record, server, sameAsStart }: OfferInput): boolean {
  if (sameAsStart) return false;
  if (record.kept || !server) return true;
  // The server did not say when it last changed: nothing proves the local version old, and losing work is worse.
  if (server.updated === null || record.savedAt > server.updated) return true;
  return record.baseVersion === server.version;
}

/** The server moved on after the draft was started: restoring it replaces newer work (no merging, only a warning). */
export function isOutdated(record: DraftRecord, server?: { version: number }): boolean {
  return server !== undefined && record.baseVersion !== null && record.baseVersion < server.version;
}
