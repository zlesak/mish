// What a draft keeper stores, worked out from what it read. Nothing here touches the storage; the keeper writes what these
// return, in the same transaction as the reading.
import { shouldOffer, type DraftRecord, type DraftWrite } from './store';

/** Whether two bodies hold the same. */
export type Equals = (a: unknown, b: unknown) => boolean;

export const same: Equals = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Where a record waits for the person's answer: beside its entity's key, which stays free for what is typed meanwhile.
 * The sign-out wipe and the purge by age take these records like any other.
 */
export const parkedKey = (key: string, savedAt: number) => `${key}~${savedAt}`;

/** A record on offer. */
export interface Offered {
  /** Where the record is now. */
  at: string;
  record: DraftRecord;
}

/**
 * A newer text that a late save leaves in place: offered although the server has changed since it was written, which
 * nothing else would do, as its editor has nothing new to write.
 */
export const keptAt = (key: string, record: DraftRecord): DraftWrite => [key, { ...record, kept: true }];

export interface SetAsideInput {
  key: string;
  /** The time the record is set aside under. */
  time: number;
  /** The record under the entity's key, and what is parked at `time`. */
  record: DraftRecord | undefined;
  there: DraftRecord | undefined;
  /** What the server has now. */
  server: { version: number; updated: number | null } | undefined;
  start: unknown;
  equals: Equals;
}

export interface SetAside {
  writes: DraftWrite[];
  /** Another text is parked at `time`, or the record is newer: read again at this one. */
  again?: number;
  /** The record goes on offer: where it is until the writes are stored. */
  held?: Offered;
}

/** Whether the record under the entity's key is set aside to be offered, deleted or left alone. */
export function planSetAside({ key, time, record, there, server, start, equals }: SetAsideInput): SetAside {
  if (!record) return { writes: [] };
  const sameAsStart = equals(record.body, start);
  // The server already holds this text; left here, it would be offered as unsaved after a later change.
  if (sameAsStart) return { writes: [[key, undefined]] };
  if (!shouldOffer({ record, ...(server ? { server } : {}), sameAsStart })) return { writes: [] };
  const occupied = there !== undefined && !equals(there.body, record.body);
  // Also when written since it was read: the parked key of that time is yet to be read.
  if (occupied || record.savedAt > time) return { writes: [], again: occupied ? time + 1 : record.savedAt };
  return {
    held: { at: key, record },
    writes: [
      [parkedKey(key, time), { ...record, savedAt: time, kept: true }],
      [key, undefined],
    ],
  };
}

export interface RestoreInput {
  key: string;
  /** The record the person asked for. */
  record: DraftRecord;
  /** What the form holds, what it was last given, and what it started from. */
  body: unknown;
  taken: unknown;
  start: unknown;
  equals: Equals;
  unsaved: boolean;
  server: { version: number } | undefined;
  openCreate: { current: unknown } | undefined;
  time: number;
  /** This page load. */
  page: string;
}

export interface SetAsideText {
  /** The typed text, set aside by "Obnovit"; undefined when nothing would be lost. */
  next: Offered | undefined;
  /** It was only restored, and not edited: not offered again on this page. */
  shelved: boolean;
}

/** The text the form holds is not lost by "Obnovit": it is set aside. */
export function textReplaced(input: RestoreInput): SetAsideText {
  const { key, record, body, taken, start, equals, unsaved, server, openCreate, time, page } = input;
  const replaced = unsaved && !equals(body, record.body) && !equals(body, start);
  if (!replaced) return { next: undefined, shelved: false };
  const shelved = equals(body, taken);
  // A time of its own, before the restored one: that record is set aside under its time by the next editor.
  const typedAt = time - 1;
  const next: Offered = {
    at: parkedKey(key, typedAt),
    record: {
      baseVersion: server?.version ?? null,
      savedAt: typedAt,
      body,
      ...(openCreate?.current ? { create: openCreate.current } : null),
      kept: true,
      ...(shelved ? { shelvedOn: page } : null),
    },
  };
  return { next, shelved };
}

export interface RestoreWriteInput {
  key: string;
  offered: Offered;
  next: Offered | undefined;
  time: number;
  /** A text under the key that must not be written over, set aside too. */
  other: DraftRecord | undefined;
}

/** The offered text takes the entity's key. */
export function restoreWrites({ key, offered, next, time, other }: RestoreWriteInput): DraftWrite[] {
  return [
    [offered.at, undefined],
    ...(other ? [keptAt(parkedKey(key, other.savedAt), other)] : []),
    ...(next ? [[next.at, next.record] satisfies DraftWrite] : []),
    [key, { ...offered.record, savedAt: time }],
  ];
}

/** What the server saved while the author typed on: the text, as `body`, is unsaved work over this version. */
export interface SavedAs {
  id: string;
  version: number;
  /** Default: the text as the editor has it. */
  body?: unknown;
}

export interface KeepInput {
  /** The editor's key, the parked key of its last write, and the key of the saved entity. */
  own: string;
  aside: string;
  to: string;
  /** The records under those three keys. */
  records: (DraftRecord | undefined)[];
  /** The editor's text. */
  body: unknown;
  left: boolean;
  saved: SavedAs | undefined;
  now: () => number;
  /** Another editor's text, which this one must not write over. */
  isForeign: (record: DraftRecord) => boolean;
}

export interface Kept {
  writes: DraftWrite[];
  /** Where the text was and is now; undefined when it stays unstored. */
  stored?: { from: string; at: string; record: DraftRecord };
}

/** Where the text of this editor is: under its key, or set aside by an editor opened since. */
function findOwn({ own, aside, records, body }: KeepInput): Offered | undefined {
  const [held, parked] = records;
  if (held && same(held.body, body)) return { at: own, record: held };
  if (parked && same(parked.body, body)) return { at: aside, record: parked };
  return undefined;
}

/** What keeps the text of an editor that was left, or whose save stored an older text of it. */
export function planKeep(input: KeepInput): Kept {
  const mine = findOwn(input);
  const { left, saved, now } = input;
  // Gone means deleted on purpose (discarded, saved since, signed out): it stays gone. An open editor's save
  // may have been sent before a new item got its id: its text is under that key by now.
  if (!mine && (left || !saved)) return { writes: [] };
  const savedAt = now();
  if (saved) return planSaved(input, saved, { mine, savedAt });
  const stored = { from: mine!.at, at: mine!.at, record: { ...mine!.record, savedAt, kept: true as const } };
  return { stored, writes: [[stored.at, stored.record]] };
}

function planSaved(input: KeepInput, saved: SavedAs, found: { mine: Offered | undefined; savedAt: number }): Kept {
  const { own, to, records, body, isForeign } = input;
  const { mine, savedAt } = found;
  const there = records[2];
  const record: DraftRecord = { baseVersion: saved.version, savedAt, body: saved.body ?? body, kept: true };
  // In place of a set-aside copy of this entity; under its key unless another editor's text is there.
  const at =
    mine && mine.at !== own && to === own
      ? mine.at
      : there && isForeign(there) && !same(there.body, record.body)
        ? parkedKey(to, savedAt)
        : to;
  // Another editor's text stays under the entity's key.
  const other = at !== to && there && !same(there.body, record.body) && !same(there.body, body);
  return {
    stored: { from: mine?.at ?? at, at, record },
    writes: [
      [at, record],
      ...(mine && mine.at !== at ? [[mine.at, undefined] satisfies DraftWrite] : []),
      ...(other ? [keptAt(to, there)] : []),
    ],
  };
}
