// The offline queue of answers (R65, #137): answers the server has not confirmed yet are also kept in IndexedDB, so a
// reload or a closed tab loses nothing; the page sends them again when it reopens the attempt or the network comes back.
// The server is unchanged (R44, ASM-047, ASM-054): a replay carries the same `clientSeq` the answer had (idempotent – the
// server keeps only a higher one), and what arrives after `deadline + 15 s` is not counted; the page then says which
// answers were lost (ASM-063). One record per user, attempt and tab (`${sub}:${attemptId}:${tabId}`, #234: tabs never
// overwrite each other; the tab that opens the attempt merges the records by the highest `seq` per question, read again
// at that moment, and takes them over), only the student's own answers
// (never a token, the key or a result), deleted after the submission, the closing, the sign-out (@mish/auth
// LOCAL_DATABASES) and at the latest after the deadline + tolerance or 24 h (ASM-064, S9). Nothing here is ever logged.
import { isEmptyAnswer } from '@mish/quiz-core';
import {
  describeError,
  isQueueExpired,
  QUEUE_MAX_AGE_MS,
  QUEUE_STORE,
  QUEUE_TOLERANCE_MS,
  type LOCAL_DATABASES,
  type StoredAnswers,
} from '@mish/auth';
import type { SavedAnswer, StudentAnswer } from '@mish/api-client/assessment';

/** The database (deleted by signOut, @mish/auth). */
export const QUEUE_DB: (typeof LOCAL_DATABASES)[0] = 'mish-attempts';
const STORE = QUEUE_STORE;
/** R44: the server accepts writes up to `deadline + 15 s` (apps/api assessment/time.ts TOLERANCE_MS). */
export const TOLERANCE_MS = QUEUE_TOLERANCE_MS;
/** R65: a record lives at most this long, with or without a time limit. */
export const MAX_AGE_MS = QUEUE_MAX_AGE_MS;
/** Bounds (hostile or broken data must not grow the store): records kept in all, answers per record (≤ 100 questions). */
export const MAX_RECORDS = 20;
export const MAX_ENTRIES = 100;

/** An answer waiting for the server: the `clientSeq` it was (or will be) sent with. */
export interface QueuedAnswer {
  answer: StudentAnswer;
  seq: number;
}

export type QueuedAnswers = Record<string, QueuedAnswer>;

/** What the sign-out reads of it is declared in @mish/auth ({@link StoredAnswers}). */
export interface QueueRecord extends StoredAnswers {
  key: string;
  /** The tab (one page load) that owns the record: tabs never write each other's record (#234). */
  tabId: string;
  quizId: string;
  entries: QueuedAnswers;
}

export interface QueueStore {
  get(key: string): Promise<QueueRecord | undefined>;
  put(record: QueueRecord): Promise<void>;
  delete(key: string): Promise<void>;
  list(): Promise<QueueRecord[]>;
}

export const queueKey = (userId: string, attemptId: string, tabId: string) => `${userId}:${attemptId}:${tabId}`;

/**
 * #234: the answers of several records of one attempt (its tabs) as one set – per question the highest `seq` wins
 * (the same rule as the server's `$lt clientSeq`); on a tie the first record (newest, see `loadForQuiz`) stays.
 */
export function mergeEntries(records: readonly Pick<QueueRecord, 'entries'>[]): QueuedAnswers {
  const out: QueuedAnswers = {};
  for (const r of records) {
    for (const [questionId, q] of Object.entries(r.entries)) {
      const have = out[questionId];
      if (have === undefined || q.seq > have.seq) out[questionId] = q;
    }
  }
  return out;
}

export const isExpired = isQueueExpired;

/** Same answer, whatever the order of object keys (the server copies answers with its own key order). */
export function sameAnswer(a: StudentAnswer | null | undefined, b: StudentAnswer | null | undefined): boolean {
  return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * ASM-062: what to send again when the attempt is open – a local answer newer than the server's (`seq` > `savedSeq`).
 * Equal or lower: the server has it already (the response was lost) or another tab wrote a newer one, which wins.
 */
export function toReplay(entries: QueuedAnswers, saved: readonly SavedAnswer[]): QueuedAnswers {
  const server = new Map(saved.map((s) => [s.questionId, s.savedSeq]));
  const out: QueuedAnswers = {};
  for (const [questionId, q] of Object.entries(entries)) {
    if (q.seq > (server.get(questionId) ?? 0)) out[questionId] = q;
  }
  return out;
}

/**
 * ASM-063: local answers the closed attempt does not hold – what the server has for that question (saved or submitted)
 * is not this answer. A cleared (empty) local answer is held whenever the server has no answer or an empty one: the
 * result is "unanswered" either way and a result item of an empty answer carries `answer: null` (#250, DEVCR NIT-2).
 * Returns question ids.
 */
export function notCounted(
  local: readonly { questionId: string; answer: StudentAnswer }[],
  serverAnswers: readonly { questionId: string; answer: StudentAnswer | null }[],
): string[] {
  const server = new Map(serverAnswers.map((s) => [s.questionId, s.answer]));
  const held = (l: { questionId: string; answer: StudentAnswer }) => {
    const s = server.get(l.questionId);
    if (isEmptyAnswer(l.answer)) return s === null || s === undefined || isEmptyAnswer(s);
    return sameAnswer(l.answer, s);
  };
  return local.filter((l) => !held(l)).map((l) => l.questionId);
}

export const entriesList = (entries: QueuedAnswers) =>
  Object.entries(entries).map(([questionId, q]) => ({ questionId, answer: q.answer }));

/** One answer as read back: a positive safe-integer seq and an answer object with its type (DEVCR NIT-4). */
function isQueuedAnswer(value: unknown): value is QueuedAnswer {
  if (typeof value !== 'object' || value === null) return false;
  const q = value as { seq?: unknown; answer?: unknown };
  return (
    Number.isSafeInteger(q.seq) &&
    (q.seq as number) > 0 &&
    typeof q.answer === 'object' &&
    q.answer !== null &&
    typeof (q.answer as { type?: unknown }).type === 'string'
  );
}

/** A record as read back: anything malformed (another version, a broken write) is dropped, not trusted. */
function isRecord(value: unknown): value is QueueRecord {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<QueueRecord>;
  return (
    typeof r.key === 'string' &&
    typeof r.userId === 'string' &&
    typeof r.attemptId === 'string' &&
    typeof r.tabId === 'string' &&
    typeof r.quizId === 'string' &&
    (r.deadline === null || typeof r.deadline === 'string') &&
    typeof r.skewMs === 'number' &&
    typeof r.updatedAt === 'number' &&
    typeof r.entries === 'object' &&
    r.entries !== null &&
    Object.keys(r.entries).length <= MAX_ENTRIES &&
    Object.values(r.entries).every(isQueuedAnswer)
  );
}

/**
 * ASM-064 at start-up: deletes expired and malformed records of any user (no content is read for that), then the
 * oldest beyond MAX_RECORDS. Returns the user's records of this quiz – also those past `deadline + 15 s` (but not past
 * 24 h): the page must still say which of their answers were not counted (ASM-063), and deletes them then.
 */
export async function loadForQuiz(
  store: QueueStore,
  userId: string,
  quizId: string,
  nowMs: number,
): Promise<QueueRecord[]> {
  const all = await store.list();
  const live: QueueRecord[] = [];
  for (const r of all) {
    const mine =
      isRecord(r) && r.userId === userId && r.quizId === quizId && r.key === queueKey(userId, r.attemptId, r.tabId);
    const keep = isRecord(r) && (mine ? nowMs - r.updatedAt < MAX_AGE_MS : !isExpired(r, nowMs));
    if (keep) live.push(r);
    else await store.delete((r as { key?: unknown }).key as string);
  }
  live.sort((a, b) => b.updatedAt - a.updatedAt);
  for (const r of live.splice(MAX_RECORDS)) await store.delete(r.key);
  return live.filter(
    (r) => r.userId === userId && r.quizId === quizId && r.key === queueKey(userId, r.attemptId, r.tabId),
  );
}

/**
 * The record of one running attempt. Writes reach the store in the order they were made (the latest state wins); after
 * `clear` nothing is written again. Storage errors are swallowed: the queue is a backup, the page works without it
 * (quota, private mode).
 */
export class AttemptQueue {
  private chain: Promise<void> = Promise.resolve();
  private latest: QueuedAnswers | null = null;
  private closed = false;
  private failed = false;
  readonly key: string;

  constructor(
    private readonly store: QueueStore,
    private readonly base: Omit<QueueRecord, 'key' | 'entries' | 'updatedAt'>,
    private readonly now: () => number = Date.now,
  ) {
    this.key = queueKey(base.userId, base.attemptId, base.tabId);
  }

  /** No write has failed (the offline banner may say the browser keeps the answers, DEVCR NIT-2). */
  get healthy(): boolean {
    return !this.failed;
  }

  /** The server's time anchor (start, read, each save): keeps the expiry check on server time. */
  setTiming(deadline: string | null, serverNow: string): void {
    const server = Date.parse(serverNow);
    this.base.deadline = deadline;
    if (Number.isFinite(server)) this.base.skewMs = server - this.now();
  }

  /**
   * The answers the server has not confirmed; none = the record is deleted. Each write is asked of the store at once,
   * never after the one before it: the page may be left at any moment, and a write not yet asked for is then lost. The
   * store keeps the order of the requests, so the latest state wins.
   */
  write(entries: QueuedAnswers): void {
    if (this.closed) return;
    this.latest = entries;
    const saved = this.save(entries);
    this.chain = Promise.all([this.chain, saved]).then(() => undefined);
  }

  private async save(entries: QueuedAnswers): Promise<void> {
    const ids = Object.keys(entries).slice(0, MAX_ENTRIES);
    try {
      if (ids.length === 0) await this.store.delete(this.key);
      else {
        await this.store.put({
          ...this.base,
          key: this.key,
          updatedAt: this.now(),
          entries: Object.fromEntries(ids.map((id) => [id, entries[id]!])),
        });
      }
    } catch (error) {
      // A backup only (see the class comment): the page goes on. Only the error's name is logged, never the record
      // (the student's answers).
      this.failed = true;
      console.warn('[quizzes] offline queue: write failed', describeError(error));
    }
  }

  /**
   * #234: this tab takes over the answers of the attempt's other records (other tabs, an earlier load): they are written
   * into this tab's record first, and only then are the other records deleted, so no moment holds them nowhere.
   */
  adopt(entries: QueuedAnswers, foreignKeys: readonly string[]): void {
    const others = foreignKeys.filter((key) => key !== this.key);
    if (this.closed || others.length === 0) return;
    this.write({ ...entries, ...this.latest });
    const written = this.chain;
    this.chain = written.then(async () => {
      if (this.closed || this.failed) return;
      // eslint-disable-next-line mish/no-dropped-rejection -- a record left over is merged and removed again at the next load
      for (const key of others) await this.store.delete(key).catch(() => undefined);
    });
  }

  /** The attempt has closed, and the record stays until what it lost can be said: signing out asks nobody about it. */
  markClosed(): void {
    this.chain = this.chain.then(async () => {
      if (this.closed) return;
      try {
        const record = await this.store.get(this.key);
        if (record) await this.store.put({ ...record, closed: true });
      } catch (error) {
        console.warn('[quizzes] offline queue: write failed', describeError(error));
      }
    });
  }

  /** Submitted or closed: the record goes, and no late write brings it back. */
  clear(): Promise<void> {
    this.closed = true;
    // eslint-disable-next-line mish/no-dropped-rejection -- a record left over is checked against the server at the next visit
    this.chain = this.chain.then(() => this.store.delete(this.key).catch(() => undefined));
    return this.chain;
  }

  /** Resolves when every write so far is done (tests). */
  idle(): Promise<void> {
    return this.chain;
  }
}

/** For tests and as a fallback: a store in memory. */
export function memoryStore(initial: QueueRecord[] = []): QueueStore & { records: Map<string, QueueRecord> } {
  const records = new Map(initial.map((r) => [r.key, structuredClone(r)]));
  return {
    records,
    get: async (key) => structuredClone(records.get(key)),
    put: async (record) => void records.set(record.key, structuredClone(record)),
    delete: async (key) => void records.delete(key),
    list: async () => [...records.values()].map((r) => structuredClone(r)),
  };
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

/** IndexedDB store: a short connection per operation, closed at once (a sign-out's deleteDatabase is never blocked). */
export function idbStore(idb: IDBFactory): QueueStore {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open(QUEUE_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'key' });
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'));
      req.onblocked = () => reject(new Error('IndexedDB open blocked'));
    });
  const run = async <T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => {
    const db = await open();
    try {
      const tx = db.transaction(STORE, mode);
      const result = request(fn(tx.objectStore(STORE)));
      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      });
      return await result;
    } finally {
      db.close();
    }
  };
  return {
    get: async (key) => (await run('readonly', (s) => s.get(key))) as QueueRecord | undefined,
    put: async (record) => void (await run('readwrite', (s) => s.put(record))),
    delete: async (key) => void (await run('readwrite', (s) => s.delete(key))),
    list: async () => (await run('readonly', (s) => s.getAll())) as QueueRecord[],
  };
}

/** Where the page gets its store: IndexedDB when the browser has it, otherwise none (memory only, as before R65). */
export const queueBackend = {
  /** One id per page load (a tab, or a reload of it). */
  tabId: (): string => crypto.randomUUID(),
  open(): QueueStore | null {
    try {
      return typeof indexedDB === 'undefined' ? null : idbStore(indexedDB);
    } catch {
      return null;
    }
  },
};
