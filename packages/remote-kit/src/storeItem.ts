// The storing of an item with versions (#1009): creates it, or repeats a create without an answer, finds the version to
// write over, saves, and says what is known when that fails. Without React: notices, the copy kept in the browser and
// the address stay with the form.
import {
  createdItem,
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
  /**
   * An earlier create without an answer turned out to have made the item with other content. Called before the body is
   * written over it.
   */
  onOlderCreate: (found: T) => void;
}

/** What is known about a save that failed. */
export type SaveFailure =
  /** Someone else changed the item: nothing was written over it. */
  | { known: 'conflict' }
  /** The server said what is wrong with the content; nothing was stored. */
  | { known: 'refused'; code: string; reasons: NonNullable<ProblemBody['errors']> }
  /** Someone else signed in meanwhile: nothing may be told about the author's item. */
  | { known: 'otherUser' }
  /** No answer: it may be stored all the same. */
  | { known: 'unknown' }
  | { known: 'notStored' };

export type StoreOutcome<T> =
  | { stored: T }
  | {
      stored?: undefined;
      failure: SaveFailure;
      error: unknown;
      /** False while only a read before the write had run. */
      sent: boolean;
      /** The item an earlier create turned out to have made: it exists, without the body of this save. */
      found: T | undefined;
    };

function failureOf(error: unknown, sent: boolean): SaveFailure {
  if (isApiError(error) && error.code === 'VERSION_CONFLICT') return { known: 'conflict' };
  if (isApiError(error) && error.status === 422 && error.errors?.length)
    return { known: 'refused', code: error.code, reasons: error.errors };
  // By name: the class is @mish/auth's.
  if (error instanceof Error && error.name === 'SessionUserChangedError') return { known: 'otherUser' };
  return { known: sent && isUnanswered(error) ? 'unknown' : 'notStored' };
}

/** Stores `body` as a new item or over `target`. Never throws: a failure is an outcome. */
export async function storeItem<B, T extends VersionedItem>(item: StoreItem<B, T>): Promise<StoreOutcome<T>> {
  const { body, memory, read } = item;
  let { target } = item;
  let found: T | undefined;
  let sent = !target;
  try {
    if (!target) {
      const first = await sendCreate(item.create, body, memory.create, read);
      if (first.repeated) await createdItem(memory.create, () => read(first.created.id!));
      memory.create.current = undefined;
      if (sameContent(first.body, body)) return { stored: first.created };
      target = found = first.created;
      item.onOlderCreate(found);
    }
    const { id, state, version: opened } = target;
    const again = () => read(id!);
    const version = await nextVersion(again, opened, memory.unknownPublish.current, memory.lost.current);
    sent = true;
    const stored = await sendSave(
      () => item.update(id!, { ...body, version }),
      again,
      { version, state, holds: item.holds },
      memory.lost,
    );
    memory.unknownPublish.current = undefined;
    return { stored };
  } catch (error) {
    return { failure: failureOf(error, sent), error, sent, found };
  }
}
