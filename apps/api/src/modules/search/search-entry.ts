import type { ClientSession, Collection, Db, Filter } from 'mongodb';
import { extractText, normalizeSearchText, searchWords } from '@mish/content';
import type { ChapterForIndex } from '../chapters';
import { literalRegex } from '../../shared/query-text';

/**
 * The search projection (ADR 0005 R26, SRC-005): one entry per chapter with its normalized text (name and the text of
 * its blocks, no JSON keys or tags, no diacritics, lower case). AR-02: collections carry the module's name.
 */
export const SEARCH_CHAPTERS_COLLECTION = 'search_chapters';
/** Singleton state of the module (the running reindex). */
export const SEARCH_STATE_COLLECTION = 'search_state';

/** Tombstones outlive the outbox's longest retry and its 7-day retention (docs/events.md "Náhrobek"). */
export const TOMBSTONE_TTL_MS = 7 * 24 * 3600_000;

export interface SearchEntryDocument {
  /** Chapter id. */
  _id: string;
  /** Normalized name + block text; empty for a tombstone. */
  text: string;
  /** The chapter version this entry reflects; a tombstone has the ChapterDeleted version (last + 1). */
  version: number;
  deleted: boolean;
  indexedAt: Date;
  /** TTL of a tombstone (index in the migration). */
  expireAt?: Date;
}

/** SRC-005: the indexed text of a chapter. */
export const indexText = (chapter: Pick<ChapterForIndex, 'name' | 'content'>): string =>
  normalizeSearchText(`${chapter.name} ${extractText(chapter.content)}`);

/**
 * SRC-001/002/003/008: every word of the query (normalized like the text) is a literal substring of the entry's text —
 * a conjunction, never "any word"; a blank query matches nothing (null). Not Mongo `$text` (no stemming, R26).
 */
export function matchFilter(q: string): Filter<SearchEntryDocument> | null {
  const words = searchWords(q);
  if (words.length === 0) return null;
  return { deleted: false, $and: words.map((w) => ({ text: { $regex: literalRegex(w) } })) };
}

export const entries = (db: Db): Collection<SearchEntryDocument> =>
  db.collection<SearchEntryDocument>(SEARCH_CHAPTERS_COLLECTION);

/**
 * Writes `entry` unless the stored one is as new or newer (same chapter version, or a tombstone of a later version):
 * read and replace in the caller's transaction, so a concurrent writer of the same entry conflicts and one retries
 * (docs/events.md "Pořadí"). Never relies on a duplicate-key error: inside a transaction that would abort it.
 */
export async function applyEntry(
  collection: Collection<SearchEntryDocument>,
  entry: SearchEntryDocument,
  session: ClientSession,
  { replaceSameVersion = false }: { readonly replaceSameVersion?: boolean } = {},
): Promise<boolean> {
  const stored = await collection.findOne({ _id: entry._id }, { session, projection: { version: 1 } });
  // The reindex rewrites an entry of the same version (the indexing rules may have changed, #74); events never do.
  if (stored !== null && (replaceSameVersion ? stored.version > entry.version : stored.version >= entry.version)) {
    return false;
  }
  await collection.replaceOne({ _id: entry._id }, entry, { session, upsert: true });
  return true;
}

export const liveEntry = (chapter: ChapterForIndex, now: Date): SearchEntryDocument => ({
  _id: chapter.id,
  text: indexText(chapter),
  version: chapter.version,
  deleted: false,
  indexedAt: now,
});

export const tombstone = (chapterId: string, version: number, now: Date): SearchEntryDocument => ({
  _id: chapterId,
  text: '',
  version,
  deleted: true,
  indexedAt: now,
  expireAt: new Date(now.getTime() + TOMBSTONE_TTL_MS),
});
