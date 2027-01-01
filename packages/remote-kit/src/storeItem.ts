// The storing of an item with versions (#1009): creates it, or repeats a create without an answer, finds the version to
// write over, saves, and says what is known when that fails. Without React: notices, the copy kept in the browser and
// the address stay with the form.
import {
  createdItem,
  failureOutcome,
  isApiError,
  isUnanswered,
  nextVersion,
  sameContent,
  sendCreate,
  sendSave,
  type LostSave,
  type OpenCreate,
  type ProblemBody,
} from '@mish/api-client';

export interface VersionedItem {
  id?: string;
  version?: number;
  state?: string;
}

/** What a form holds between its saves: an end that is not known yet. */
export interface SaveMemory<B, T> {
  /** A create without an answer: the next save repeats it instead of creating a second item. */
  create: { current: OpenCreate<B> | undefined };
  /** A save without an answer: the next one first reads whether it was stored. */
  lost: { current: LostSave<T> | undefined };
  /** The version of a publish whose result is unknown. */
  unknownPublish: { current: number | undefined };
}

export interface StoreItem<B, T> {
  body: B;
  /** The stored item the body is written over; absent for a new one. */
  target: T | undefined;
  memory: SaveMemory<B, T>;
  create: (body: B, key: string) => Promise<T>;
  read: (id: string) => Promise<T>;
  update: (id: string, body: B & { version: number }) => Promise<T>;
  /** Whether a stored item holds what `body` sends: how a save without an answer is recognised. */
  holds: (saved: T) => boolean;
  /** The state the save leaves the item in, where the update sets one; else the target's. */
  state?: string;
  /**
   * A repeated create is done when the item read after it `holds` the body, whatever the create was sent with; else when
   * it was sent with this body.
   */
  asRead?: boolean;
  /**
   * An earlier create without an answer turned out to have made the item with other content: `found` is what the create
   * answered, `read` the item as it was read after that. Awaited before the body is written over it: over the item it
   * returns, else over `found`.
   */
  onOlderCreate: (found: T, read: T) => T | void | Promise<T | void>;
}

/** What is known about a save that failed. */
export type SaveFailure =
  /** Someone else changed the item: nothing was written over it. */
  | { known: 'conflict' }
  /** The server said what is wrong with the content; nothing was stored. */
  | { known: 'refused'; code: string; reasons: NonNullable<ProblemBody['errors']> }
  /** Someone else signed in meanwhile: nothing may be told about the author's item. */
  | { known: 'otherUser' }
  /** It may be stored all the same: no answer, or nothing says what became of an earlier request. */
  | { known: 'unknown' }
  /** Nothing was sent, or the server said no. */
  | { known: 'notStored' };

export type StoreOutcome<T> =
  /**
   * `read`: the item read after a repeated create, which may hold what others changed since. With `asRead` it is the one
   * to take: `stored` is then what the create answered and may lack the body.
   */
  | { stored: T; read?: T }
  | {
      stored?: undefined;
      failure: SaveFailure;
      error: unknown;
      /** False while only a read before the write had run. */
      sent: boolean;
      /** The item an earlier create turned out to have made: it exists, without the body of this save. */
      found: T | undefined;
    };

/** `open`: a request that may have stored something is still unaccounted for. Also for a form with requests of its own. */
export function failureOf(error: unknown, sent: boolean, open: boolean): SaveFailure {
  if (isApiError(error) && error.code === 'VERSION_CONFLICT') return { known: 'conflict' };
  if (isApiError(error) && error.status === 422 && error.errors?.length)
    return { known: 'refused', code: error.code, reasons: error.errors };
  // By name: the class is @mish/auth's.
  if (error instanceof Error && error.name === 'SessionUserChangedError') return { known: 'otherUser' };
  // A create that was done, but is not named.
  const done = isApiError(error) && error.code === 'REQUEST_ALREADY_DONE';
  return { known: open || done || (sent && isUnanswered(error)) ? 'unknown' : 'notStored' };
}

/** Stores `body` as a new item or over `target`. Never throws: a failure is an outcome. */
export async function storeItem<B, T extends VersionedItem>(item: StoreItem<B, T>): Promise<StoreOutcome<T>> {
  const { body, memory, read } = item;
  let { target } = item;
  let found: T | undefined;
  let sent = !target;
  /** What this save's own write left to look for, once its answer is lost. */
  let written: LostSave<T> | undefined;
  try {
    if (!target) {
      const first = await sendCreate(item.create, body, memory.create, read);
      const again = first.repeated ? await createdItem(memory.create, () => read(first.created.id!)) : undefined;
      memory.create.current = undefined;
      const done = item.asRead && again ? item.holds(again) : sameContent(first.body, body);
      if (done) return { stored: first.created, ...(again ? { read: again } : {}) };
      found = first.created;
      // Other content than was sent: the create was a repeated one, so the item was read.
      target = (await item.onOlderCreate(found, again!)) || found;
    }
    const { id, state, version: opened } = target;
    const again = () => read(id!);
    const version = await nextVersion(again, opened, memory.unknownPublish.current, memory.lost.current);
    sent = true;
    written = { version, state: item.state ?? state, holds: item.holds };
    const stored = await sendSave(() => item.update(id!, { ...body, version }), again, written, memory.lost);
    memory.unknownPublish.current = undefined;
    return { stored };
  } catch (error) {
    // A create stays open while its end is not known. A lost write's check may end with the sign-in, which says nothing;
    // and one of an earlier save that failed before this write leaves that save unaccounted for.
    const open = !target
      ? memory.create.current !== undefined
      : written
        ? memory.lost.current === written && failureOutcome(error) === null
        : memory.lost.current !== undefined && failureOutcome(error) !== 'refused';
    return { failure: failureOf(error, sent, open), error, sent, found };
  }
}
