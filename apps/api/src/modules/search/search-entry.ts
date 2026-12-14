import { BSON, type ClientSession, type Collection, type Db, type Filter } from 'mongodb';
import { chapterParts, extractText, normalizeSearchText, searchWords } from '@mish/content';
import type { ChapterForIndex } from '../chapters';
import { literalRegex } from '../../shared/query-text';

/**
 * The search projection (ADR 0005 R26, SRC-005): one entry per chapter with its normalized text (name and the text of
 * its blocks, no JSON keys or tags, no diacritics, lower case). AR-02: collections carry the module's name.
 */
export const SEARCH_CHAPTERS_COLLECTION = 'search_chapters';
/** Singleton state of the module (the running reindex). */
export const SEARCH_STATE_COLLECTION = 'search_state';

/**
 * PV-11 (#53, SRC-022/023): one segment of a chapter's text for snippets, in document order. A part of the outline —
 * before the first subchapter (`null`) or one subchapter (the id of its level-1 header, as the reader's outline) — is
 * cut into segments of at most SEGMENT_LENGTH at spaces, so a search reads and maps back only the few segments it
 * shows (DEVCR-PV-11 MINOR-3). `text` is `original` normalized like the entry's `text`. No offset map is stored
 * (DEVCR-PV-11 MAJOR-1: it grew with every combining mark past the BSON limit); the snippet maps its segment at query
 * time (`normalizeWithMap`). The chapter's name is not a part: a match only in the name has no snippet.
 */
export interface SearchPart {
  subchapterId: string | null;
  /** The segment's text with diacritics, without tags; what a snippet shows. */
  original: string;
  text: string;
  /** Text of the same part precedes / follows this segment (the snippet marks that end "…"). */
  lead?: true;
  trail?: true;
}

/** Longest segment (UTF-16 units of `original`): bounds what one snippet reads (MINOR-3). */
export const SEGMENT_LENGTH = 2048;

/**
 * Largest stored entry (BSON bytes), comfortably under Mongo's 16 MiB. A valid chapter (≤ 2 MiB of content) gives
 * at most about 6 MiB in Latin or Czech text of any form (original, segments normalized, whole text normalized); only
 * a script that NFD expands (Hangul, ×3) can go over, and then the entry keeps its text without parts.
 */
export const ENTRY_BUDGET = 8 * 1024 * 1024;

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
  /** PV-11: the text per subchapter for snippets; missing in a tombstone and in an entry written before PV-11. */
  parts?: SearchPart[];
  /** PV-11: the parts (and, past the budget even without them, the text) were left out to fit ENTRY_BUDGET. */
  partsOmitted?: true;
}

/** SRC-005: the indexed text of a chapter. */
export const indexText = (chapter: Pick<ChapterForIndex, 'name' | 'content'>): string =>
  normalizeSearchText(`${chapter.name} ${extractText(chapter.content)}`);

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

/** `original` (white space already single spaces) cut at spaces into pieces of at most SEGMENT_LENGTH. */
function segmentsOf(original: string): string[] {
  const out: string[] = [];
  let rest = original;
  while (rest.length > SEGMENT_LENGTH) {
    let cut = rest.lastIndexOf(' ', SEGMENT_LENGTH);
    if (cut > 0) {
      out.push(rest.slice(0, cut));
      rest = rest.slice(cut + 1);
      continue;
    }
    // One word longer than a segment: a hard cut, never between the halves of a surrogate pair.
    cut = SEGMENT_LENGTH;
    if (isHighSurrogate(rest.charCodeAt(cut - 1))) cut--;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  out.push(rest);
  return out;
}

/** PV-11: the segments of a chapter's content for snippets (`chapterParts`, each part cut by `segmentsOf`). */
export const indexParts = (content: unknown): SearchPart[] =>
  chapterParts(content).flatMap(({ subchapterId, original }) => {
    const pieces = segmentsOf(original);
    return pieces.map((piece, i) => ({
      subchapterId,
      original: piece,
      text: normalizeSearchText(piece),
      ...(i > 0 ? { lead: true as const } : {}),
      ...(i < pieces.length - 1 ? { trail: true as const } : {}),
    }));
  });

/**
 * DEVCR-PV-11 MAJOR-1: an entry that fits `budget` BSON bytes. Over it the parts go (the chapter stays searchable,
 * without snippets); over it still, the text goes too (never reached by a valid chapter: kept so a write can never
 * fail on size and leave the previous entry's text in place).
 */
export function boundedEntry(entry: SearchEntryDocument, budget = ENTRY_BUDGET): SearchEntryDocument {
  if (BSON.calculateObjectSize(entry) <= budget) return entry;
  const withoutParts: SearchEntryDocument = { ...entry, parts: [], partsOmitted: true };
  if (BSON.calculateObjectSize(withoutParts) <= budget) return withoutParts;
  return { ...withoutParts, text: '' };
}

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

/** The entry of a chapter as it is now, within ENTRY_BUDGET (`boundedEntry`). */
export const liveEntry = (chapter: ChapterForIndex, now: Date): SearchEntryDocument =>
  boundedEntry({
    _id: chapter.id,
    text: indexText(chapter),
    version: chapter.version,
    deleted: false,
    indexedAt: now,
    parts: indexParts(chapter.content),
  });

export const tombstone = (chapterId: string, version: number, now: Date): SearchEntryDocument => ({
  _id: chapterId,
  text: '',
  version,
  deleted: true,
  indexedAt: now,
  expireAt: new Date(now.getTime() + TOMBSTONE_TTL_MS),
});
