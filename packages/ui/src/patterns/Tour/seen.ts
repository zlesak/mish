// "Seen" state of the guided tour (#456): remembered in this browser only (no API change), per user id and per tour
// version. A tour is a set of parts (the intro, a role's steps), each with its own version number; raising a version
// offers the tour again to a user who saw the older one. Storage can be missing or throw (private mode, blocked site
// data): then nothing is remembered and the tour is offered again on the next visit, which is harmless.

/** Version number of every part of a tour, e.g. `{ intro: 1, teacher: 1 }`. */
export type TourVersions = Readonly<Record<string, number>>;

/** The part of the Storage API the store needs (window.localStorage, or a stand-in in tests). */
export interface TourSeenStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** localStorage key prefix; the user's id (`sub`) follows. */
export const TOUR_SEEN_PREFIX = 'mish.tour-seen.';

export const tourSeenKey = (userId: string) => `${TOUR_SEEN_PREFIX}${userId}`;

function browserStorage(): TourSeenStorage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The versions `userId` has seen (an empty record when nothing, or something unreadable, is stored). */
export function readTourSeen(userId: string, storage = browserStorage()): Record<string, number> {
  let raw: string | null;
  try {
    raw = storage?.getItem(tourSeenKey(userId)) ?? null;
  } catch {
    return {};
  }
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, number] => Number.isInteger(entry[1])),
    );
  } catch {
    return {};
  }
}

/** True when `userId` has seen every part of the tour in at least its current version. */
export function isTourSeen(userId: string, versions: TourVersions, storage = browserStorage()): boolean {
  const seen = readTourSeen(userId, storage);
  return Object.entries(versions).every(([part, version]) => (seen[part] ?? 0) >= version);
}

/** Remembers that `userId` has seen (started, finished or declined) these parts in these versions. */
export function markTourSeen(userId: string, versions: TourVersions, storage = browserStorage()): void {
  const next = { ...readTourSeen(userId, storage) };
  for (const [part, version] of Object.entries(versions)) next[part] = Math.max(next[part] ?? 0, version);
  try {
    storage?.setItem(tourSeenKey(userId), JSON.stringify(next));
  } catch (error) {
    // Not remembered in this browser: the tour is offered again next time.
    console.warn('tour seen state not saved', (error as Error | undefined)?.name);
  }
}
