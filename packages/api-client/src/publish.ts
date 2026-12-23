import { ApiError, failureOutcome, isApiError } from './problem';

/**
 * Publishes the `version` the author has just saved. After a publish without an answer the object is read again.
 * `changed`: someone else has changed it since the save. `unknown`: it could not be read. The publish's error is thrown
 * when nothing was published.
 */
export async function publishSaved(
  publish: () => Promise<unknown>,
  read: () => Promise<{ version?: number; state?: string }>,
  version: number,
): Promise<'published' | 'changed' | 'unknown'> {
  try {
    await publish();
  } catch (error) {
    if (isApiError(error) && error.code === 'VERSION_CONFLICT') return 'changed';
    if (failureOutcome(error) !== 'unanswered') throw error;
    const found = await read().catch(() => undefined);
    if (!found) return 'unknown';
    // A publish adds one version.
    if (found.state === 'published' && (found.version === version || found.version === version + 1)) return 'published';
    if (found.version !== version) return 'changed';
    throw error;
  }
  return 'published';
}

const problem = (status: number, code: string) => new ApiError({ type: 'about:blank', title: code, status, code });
const conflict = () => problem(409, 'VERSION_CONFLICT');

type Versioned = { version?: number; state?: string };

/** A save without an answer: what the object holds once it is stored. */
export interface LostSave<T> {
  /** The version the save was sent over. */
  version: number;
  state: string | undefined;
  holds: (found: T) => boolean;
}

export const isStored = <T extends Versioned>(found: T, sent: LostSave<T>) =>
  found.version === sent.version + 1 && found.state === sent.state && sent.holds(found);

/**
 * Sends a save. Without an answer the object is read: the save is done only when it holds what was sent, one version
 * on and in the same state. Else it fails as `NOT_SAVED` (unchanged), `SAVE_UNKNOWN` (it could not be read) or a
 * version conflict. `lost` keeps what was sent, so that the next write can see a save that was stored later.
 */
export async function sendSave<T extends Versioned, W = T>(
  write: () => Promise<W>,
  read: () => Promise<T>,
  sent: LostSave<T>,
  lost: { current: LostSave<T> | undefined },
): Promise<W | T> {
  let saved: W | T;
  try {
    saved = await write();
  } catch (error) {
    if (failureOutcome(error) !== 'unanswered') throw error;
    lost.current = sent;
    const found = await read().catch((failure: unknown) => {
      // The session ended meanwhile: that is what to say, nothing about the save.
      if (failureOutcome(failure) === null) throw failure;
      return undefined;
    });
    if (!found) throw problem(500, 'SAVE_UNKNOWN');
    if (found.version === sent.version) throw problem(400, 'NOT_SAVED');
    if (!isStored(found, sent)) throw conflict();
    saved = found;
  }
  lost.current = undefined;
  return saved;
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
  const found = await read();
  if (lost && isStored(found, lost)) return found.version!;
  if (saved === undefined) return opened;
  if (found.version === saved && found.state === 'draft') return saved;
  throw conflict();
}
