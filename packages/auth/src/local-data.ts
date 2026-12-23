// What this app keeps in the browser for the signed-in user (R57 drafts of editors, R65 offline queue of quiz answers):
// the student's own answers and the teacher's unsaved texts, never tokens. Signing out deletes it (S9: a shared PC must
// not hand them to the next person), so the names live here, next to signOut, and the features import them.
/** IndexedDB databases with per-user data: `mish-attempts` (V11-3, R65), `mish-drafts` (V11-2, R57). */
export const LOCAL_DATABASES = ['mish-attempts', 'mish-drafts'] as const;

/** Sign-out never waits longer than this for the browser (a database held open by another tab reports `blocked`). */
export const CLEAR_LOCAL_DATA_TIMEOUT_MS = 500;

/**
 * Deletes the databases of LOCAL_DATABASES. Resolves when each request has finished, failed or been blocked (the browser
 * deletes a blocked one as soon as the other tab closes it), or after the timeout; never rejects and logs nothing.
 */
export function clearLocalData(
  idb?: Pick<IDBFactory, 'deleteDatabase'>,
  timeoutMs: number = CLEAR_LOCAL_DATA_TIMEOUT_MS,
): Promise<void> {
  let factory: Pick<IDBFactory, 'deleteDatabase'> | undefined;
  try {
    // Read here, not as a default parameter: the getter itself throws where storage is denied (DEVCR-V11-3 MAJOR-1).
    factory = idb ?? globalThis.indexedDB;
  } catch {
    return Promise.resolve(); // no storage, so nothing of the user's is kept here
  }
  if (factory === undefined) return Promise.resolve();
  const each = LOCAL_DATABASES.map(
    (name) =>
      new Promise<void>((resolve) => {
        try {
          const request = factory.deleteDatabase(name);
          request.onsuccess = () => resolve();
          request.onerror = () => resolve();
          request.onblocked = () => resolve();
        } catch {
          resolve(); // storage disabled (private mode, policy): nothing to delete
        }
      }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  return Promise.race([Promise.all(each).then(() => undefined), timeout]).finally(() => clearTimeout(timer));
}

// The queue of quiz answers in `mish-attempts` (R65, ASM-064). The quizzes app writes it (player/localQueue.ts); the
// shell asks about it before a sign-out deletes it (NAV-006). What both must agree on is here.
export const QUEUE_STORE = 'queue';
/** R44: the server accepts writes up to `deadline + 15 s`. */
export const QUEUE_TOLERANCE_MS = 15_000;
/** R65: a record lives at most this long. */
export const QUEUE_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/** What a record of the queue says about itself. */
export interface StoredAnswers {
  userId: string;
  attemptId: string;
  /** The attempt's deadline (server time), null without a limit. */
  deadline: string | null;
  /** serverNow − Date.now() when written: the expiry check uses the server's time, not the device's. */
  skewMs: number;
  /** Date.now() of the last write. */
  updatedAt: number;
  /** The answers the server has not confirmed, by question id. */
  entries: Record<string, unknown>;
  /** The attempt has closed: the record only waits for the next visit to say what was not counted (ASM-063). */
  closed?: true;
}

/** Past `deadline + 15 s` (server time) or older than 24 h: the server would not take these answers any more. */
export function isQueueExpired(
  record: Pick<StoredAnswers, 'deadline' | 'skewMs' | 'updatedAt'>,
  nowMs: number,
): boolean {
  if (!(nowMs - record.updatedAt < QUEUE_MAX_AGE_MS)) return true;
  if (record.deadline === null) return false;
  const deadline = Date.parse(record.deadline);
  return !Number.isFinite(deadline) || deadline + QUEUE_TOLERANCE_MS < nowMs + record.skewMs;
}

/** A click on "Odhlásit se" never waits longer than this for the browser's storage. */
export const QUEUED_ANSWERS_TIMEOUT_MS = 1_000;

/**
 * How a browser says that it gives this page no storage at all (blocked cookies; a private window of an older Firefox),
 * so nothing of the person's can wait in it.
 */
const isDenied = (error: unknown) =>
  ['SecurityError', 'InvalidStateError'].includes((error as { name?: string } | null)?.name ?? '');

/**
 * The database as it is, or null where there is none to be had: it does not exist (opening must not create an empty one
 * for the app to trip over) or storage is denied. Rejects for any other failure: there may be answers in it.
 */
function openExisting(idb: IDBFactory): Promise<IDBDatabase | null> {
  return new Promise((resolve, reject) => {
    const failed = (error: unknown) => (isDenied(error) ? resolve(null) : reject(error));
    try {
      const request = idb.open(LOCAL_DATABASES[0]);
      let missing = false;
      // Only a database that did not exist is upgraded by an open without a version.
      request.onupgradeneeded = () => {
        missing = true;
        request.transaction?.abort();
      };
      request.onerror = () => (missing ? resolve(null) : failed(request.error));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
    } catch (error) {
      failed(error);
    }
  });
}

function isStored(value: unknown): value is StoredAnswers {
  const r = value as Partial<StoredAnswers> | null;
  return (
    typeof r?.userId === 'string' &&
    typeof r.attemptId === 'string' &&
    (r.deadline === null || typeof r.deadline === 'string') &&
    typeof r.skewMs === 'number' &&
    typeof r.updatedAt === 'number' &&
    typeof r.entries === 'object' &&
    r.entries !== null
  );
}

async function readAll(db: IDBDatabase): Promise<unknown[]> {
  try {
    if (!db.objectStoreNames.contains(QUEUE_STORE)) return [];
    return await new Promise((resolve, reject) => {
      const request = db.transaction(QUEUE_STORE, 'readonly').objectStore(QUEUE_STORE).getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB read failed'));
    });
  } finally {
    db.close();
  }
}

/** `timed` = an attempt of theirs has a limit; 'unknown' = the browser has the queue but did not tell in time. */
export type QueuedAnswersFound = { timed: boolean } | 'unknown' | null;

/**
 * Whether answers of `userId` wait in the browser that the server still takes. Not loaded on demand: a slow or missing
 * chunk would read as "nothing waits", and the answers would be deleted unasked. Never rejects and never takes longer
 * than the timeout: the question must not stand in the way of signing out.
 */
export function findQueuedAnswers(
  userId: string,
  idb?: IDBFactory,
  now: () => number = Date.now,
): Promise<QueuedAnswersFound> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = async (): Promise<QueuedAnswersFound> => {
    let factory: IDBFactory | undefined;
    try {
      // Read here: the getter itself throws where storage is denied.
      factory = idb ?? globalThis.indexedDB;
    } catch {
      return null;
    }
    const db = factory === undefined ? null : await openExisting(factory);
    if (!db) return null;
    const mine = (await readAll(db)).filter(isStored).filter((r) => r.userId === userId);
    const closed = new Set(mine.filter((r) => r.closed).map((r) => r.attemptId));
    const at = now();
    const waiting = mine.filter(
      (r) => !closed.has(r.attemptId) && Object.keys(r.entries).length > 0 && !isQueueExpired(r, at),
    );
    return waiting.length === 0 ? null : { timed: waiting.some((r) => r.deadline !== null) };
  };
  const timeout = new Promise<'unknown'>((resolve) => {
    timer = setTimeout(() => resolve('unknown'), QUEUED_ANSWERS_TIMEOUT_MS);
  });
  return Promise.race([read().catch(() => 'unknown' as const), timeout]).finally(() => clearTimeout(timer));
}
