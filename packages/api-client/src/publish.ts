import { ApiError, failureOutcome, isApiError } from './problem';
import { afterWaiting } from './waiting';

/**
 * A write (or the read around it) with no answer this long counts as one with an unknown result (#715). The gateway
 * answers 504 after 60 s (nginx `proxy_read_timeout`), so it speaks first.
 */
export const SAVE_GIVE_UP_MS = 90_000;

class NoAnswerError extends Error {
  constructor() {
    super('no answer in time');
    this.name = 'NoAnswerError';
  }
}

/**
 * The answer of `work`, or a failure after {@link SAVE_GIVE_UP_MS}. The request is not aborted: aborting tells nothing
 * about what the server did with it, and a slow one that still arrives is found by the next save.
 */
export function answerWithin<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = afterWaiting(SAVE_GIVE_UP_MS, () => reject(new NoAnswerError()));
    work.then(
      (value) => (stop(), resolve(value)),
      (error: unknown) => (stop(), reject(error)),
    );
  });
}

type Versioned = { version?: number; state?: string };

/** Whether a publish of `version` is stored: a publish adds one, and an object already published keeps it. */
export const publishedAt = (found: Versioned, version: number) =>
  found.state === 'published' && (found.version === version || found.version === version + 1);

/**
 * Publishes the `version` the author has just saved. After a publish without an answer the object is read again.
 * `changed`: someone else has changed it since the save. `unknown`: it could not be read. The publish's error is thrown
 * when nothing was published.
 */
export async function publishSaved(
  publish: () => Promise<unknown>,
  read: () => Promise<{ version?: number; state?: string }>,
  version: number,
  /** The refusal of a publish over another version: it may say who saved (`savedBy`). */
  onConflict?: (error: unknown) => void,
): Promise<'published' | 'changed' | 'unknown'> {
  try {
    await answerWithin(publish());
  } catch (error) {
    if (isApiError(error) && error.code === 'VERSION_CONFLICT') {
      onConflict?.(error);
      return 'changed';
    }
    if (failureOutcome(error) !== 'unanswered') throw error;
    // eslint-disable-next-line mish/no-dropped-rejection -- no answer is 'unknown' below
    const found = await answerWithin(read()).catch(() => undefined);
    if (!found) return 'unknown';
    if (publishedAt(found, version)) return 'published';
    if (found.version !== version) return 'changed';
    // The request is still out: nothing says that it will not publish.
    if (error instanceof NoAnswerError) return 'unknown';
    throw error;
  }
  return 'published';
}

const problem = (status: number, code: string) => new ApiError({ type: 'about:blank', title: code, status, code });
const conflict = () => problem(409, 'VERSION_CONFLICT');

/** A save without an answer: what the object holds once it is stored. */
export interface LostSave<T> {
  /** The version the save was sent over. */
  version: number;
  state: string | undefined;
  holds: (found: T) => boolean;
}

export const isStored = <T extends Versioned>(found: T, sent: LostSave<T>) =>
  found.version === sent.version + 1 && found.state === sent.state && sent.holds(found);

/** The server's own failure on the write (500): not an outage, and not a word on whether the save was stored. */
export const isServerFault = (error: unknown) =>
  isApiError(error) &&
  (error.params?.['serverFault'] === true || (error.status === 500 && error.code === 'INTERNAL_ERROR'));
const faultySave = () =>
  new ApiError({
    type: 'about:blank',
    title: 'SAVE_UNKNOWN',
    status: 500,
    code: 'SAVE_UNKNOWN',
    params: { serverFault: true },
  });

/**
 * Sends a save. Without an answer the object is read: the save is done only when it holds what was sent, one version
 * on and in the same state. Else it fails as `NOT_SAVED` (unchanged), `SAVE_UNKNOWN` (it could not be read, or the
 * server failed: `isServerFault`, #723) or a version conflict. `lost` keeps what was sent, so that the next write can see a save that was stored later.
 */
export async function sendSave<T extends Versioned, W = T>(
  write: () => Promise<W>,
  read: () => Promise<T>,
  sent: LostSave<T>,
  lost: { current: LostSave<T> | undefined },
): Promise<W | T> {
  let saved: W | T;
  try {
    saved = await answerWithin(write());
  } catch (error) {
    if (failureOutcome(error) !== 'unanswered') throw error;
    lost.current = sent;
    const found = await answerWithin(read()).catch((failure: unknown) => {
      // The session ended meanwhile: that is what to say, nothing about the save.
      if (failureOutcome(failure) === null) throw failure;
      return undefined;
    });
    if (isServerFault(error) && (!found || found.version === sent.version)) throw faultySave();
    if (!found) throw problem(500, 'SAVE_UNKNOWN');
    // Unchanged so far says nothing while the request is still out.
    if (found.version === sent.version)
      throw error instanceof NoAnswerError ? problem(500, 'SAVE_UNKNOWN') : problem(400, 'NOT_SAVED');
    if (!isStored(found, sent)) throw conflict();
    saved = found;
  }
  lost.current = undefined;
  return saved;
}

/** A create whose outcome is not known: what to send again, with its key, to learn what happened. */
export interface OpenCreate<B> {
  body: B;
  key: string;
  sentAt: number;
}

/** The server forgets a key after 24 h: sent again later it would create a second item. A margin for slow clocks. */
const KEY_LIFE_MS = 24 * 60 * 60 * 1000 - 5 * 60 * 1000;

/** Refusals of the operation itself: nothing is stored under the key. A 401, 403 or 429 is answered before the key. */
const NOTHING_STORED = [400, 404, 409, 422];

const isAlreadyDone = (error: unknown): error is ApiError => isApiError(error) && error.code === 'REQUEST_ALREADY_DONE';

/** What `409 REQUEST_ALREADY_DONE` names (#737): the id of what the request made (common.yaml `Problem.params.id`). */
export function madeId(error: unknown): string | undefined {
  const id = isAlreadyDone(error) ? error.params?.['id'] : undefined;
  return typeof id === 'string' ? id : undefined;
}

/**
 * The item a 409 named, read in place of the answer that was never stored. It is what the create made: version 1, so a
 * later change by someone else is a conflict. The create stays open: the caller clears it (`createdItem`).
 */
async function readMade<B, T>(
  id: string,
  read: (id: string) => Promise<T>,
  open: { current: OpenCreate<B> | undefined },
) {
  const sent = open.current;
  const item = await createdItem(open, () => read(id));
  open.current = sent;
  return typeof item === 'object' && item !== null && 'version' in item ? { ...item, version: 1 } : item;
}

/**
 * Sends a create. While the outcome of an earlier one is open, that one is sent again instead of `body`, with its own
 * key and content: the server answers with what it stored then, or stores it now (`repeated`; the caller stores what
 * was typed since as an edit). Without an answer to the repeat nothing else is created: `CREATE_UNKNOWN`, or
 * `CREATE_STALE` once the key is forgotten. The caller clears `open` when it has the item (`createdItem`).
 * `409 REQUEST_ALREADY_DONE` is a repeat that was answered too: `read` gets the item it names.
 */
export async function sendCreate<B, T>(
  write: (body: B, key: string) => Promise<T>,
  body: B,
  open: { current: OpenCreate<B> | undefined },
  read: (id: string) => Promise<T>,
): Promise<{ created: T; body: B; repeated: boolean }> {
  const earlier = open.current;
  if (earlier) {
    if (Date.now() - earlier.sentAt > KEY_LIFE_MS) {
      // Said once: the author looks for the item, and the next save creates one knowingly.
      open.current = undefined;
      throw problem(500, 'CREATE_STALE');
    }
    try {
      return { created: await answerWithin(write(earlier.body, earlier.key)), body: earlier.body, repeated: true };
    } catch (error) {
      if (failureOutcome(error) === null) throw error;
      const id = madeId(error);
      if (id) return { created: await readMade(id, read, open), body: earlier.body, repeated: true };
      // Made, but not named: only the author can look for it.
      if (isAlreadyDone(error)) {
        open.current = undefined;
        throw error;
      }
      if (!isApiError(error) || !NOTHING_STORED.includes(error.status)) throw problem(500, 'CREATE_UNKNOWN');
      open.current = undefined;
    }
  }
  const sent = { body, key: crypto.randomUUID(), sentAt: Date.now() };
  // Set before the request: the author may leave while it runs, and the local draft takes it along.
  open.current = sent;
  try {
    return { created: await answerWithin(write(body, sent.key)), body, repeated: false };
  } catch (error) {
    if (error instanceof NoAnswerError) throw problem(500, 'CREATE_UNKNOWN');
    const id = madeId(error);
    if (id) return { created: await readMade(id, read, open), body, repeated: true };
    if (failureOutcome(error) !== 'unanswered') open.current = undefined;
    throw error;
  }
}

/** Reads the item a repeated create answered with: it may have been deleted since (`CREATE_STALE`). */
export async function createdItem<T>(open: { current: unknown }, read: () => Promise<T>): Promise<T> {
  try {
    const item = await answerWithin(read());
    open.current = undefined;
    return item;
  } catch (error) {
    if (failureOutcome(error) === null) throw error;
    if (!isApiError(error) || error.status !== 404) throw problem(500, 'CREATE_UNKNOWN');
    open.current = undefined;
    throw problem(500, 'CREATE_STALE');
  }
}

/** Equal as stored content: the order of keys and the sizes the server adds to a picture do not count. */
export function sameContent(a: unknown, b: unknown): boolean {
  const sorted = (key: string, value: unknown) => {
    if (key === 'width' || key === 'height') return undefined;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)));
  };
  return JSON.stringify(a, sorted) === JSON.stringify(b, sorted);
}

/**
 * The version to write over. `saved` is that of a publish whose result is unknown: the object is read first and written
 * over only while it is still the draft that save left. Anything else fails as a version conflict before anything is
 * sent, so no version is taken over silently: it may be published by now.
 */
export async function nextVersion<T extends Versioned>(
  read: () => Promise<T>,
  opened = 1,
  saved?: number,
  lost?: LostSave<T>,
): Promise<number> {
  if (saved === undefined && !lost) return opened;
  const found = await answerWithin(read());
  if (lost && isStored(found, lost)) return found.version!;
  // A save without an answer may have gone over a later version than the one opened (an earlier lost save, found stored).
  if (saved === undefined) return Math.max(opened, lost?.version ?? opened);
  if (found.version === saved && found.state === 'draft') return saved;
  throw conflict();
}
