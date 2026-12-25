import type { ClientSession, Db } from 'mongodb';
import { z } from 'zod';
import { buildOutline } from '@mish/content';
import { queryValues } from '../../../shared/query-values';
import type { ChapterDocument, QuickChapterView } from '../chapter';

/**
 * Reading progress (#88, ADR 0007 R56, CH-030…032): one document per user and chapter, in the `chapters` module. It is
 * operational data of the student's own reading, not analytics: analytics never reads it (ADR 0007 R56 addendum,
 * ADR 0008); "Moje studium" (AN-6) gets the counts through `ReadingSummarySource`, this module reading its own rows.
 * A write by a learner emits learning events next to it instead (CH-036, `./learning.ts`). The row dies with
 * the chapter (same transaction as `deleteChapter`) and with the user (`ChaptersPublicApi.erase`).
 */
export const READING_COLLECTION = 'chapter_reading';

/** CH-030 / the contract: at most this many read subchapters are stored per chapter. */
export const MAX_READ_SUBCHAPTERS = 500;
/** `GET /chapters/reading-progress`: `size` 1–20, default 10 (docs/api/chapter.yaml). */
export const READING_PAGE_DEFAULT = 10;
export const READING_PAGE_MAX = 20;

export interface ReadingDocument {
  /** `${sub}:${chapterId}`, so a user has one row per chapter and the write needs no lookup. */
  _id: string;
  userId: string;
  chapterId: string;
  lastSubchapterId: string | null;
  /**
   * A set (`uniqueItems`, at most MAX_READ_SUBCHAPTERS); may still hold ids of subchapters deleted since (ignored on
   * output; dropped by a write once the limit is reached, so they never count toward it, #234).
   */
  readSubchapterIds: string[];
  lastVisited: Date;
}

export interface ReadingProgressView {
  readonly chapterId: string;
  readonly lastSubchapterId: string | null;
  readonly readSubchapterIds: readonly string[];
  readonly lastVisited: string | null;
}

export interface ReadingChapterView {
  readonly chapter: QuickChapterView;
  readonly progress: ReadingProgressView;
  readonly subchapterCount: number;
}

export const readingId = (sub: string, chapterId: string): string => `${sub}:${chapterId}`;

/** common.yaml `Id` pattern, the shape of a subchapter id (the block id of a level-1 heading, CH-018). */
const subchapterId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** ReadingProgressUpdate: exactly these two keys (`additionalProperties: false`). */
export const readingUpdateSchema = z.strictObject({ subchapterId, read: z.boolean() });
export type ReadingUpdate = z.infer<typeof readingUpdateSchema>;

export const readingListQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(READING_PAGE_MAX).default(READING_PAGE_DEFAULT),
  /** Only these of the caller's chapters in progress (#669: the ones a page of a listing shows); at most 20. */
  chapterId: queryValues(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/)),
});
export type ReadingListQuery = z.infer<typeof readingListQuerySchema>;

/** The subchapters of the current content in document order: the level-1 headings (`buildOutline`, CH-018). */
export function subchapterIdsOf(doc: Pick<ChapterDocument, 'content'>): string[] {
  return buildOutline(doc.content).subchapters.map((s) => s.id);
}

/** What the client gets: ids of subchapters that are gone are ignored (CH-032), the read ones in content order. */
export function toProgressView(
  chapterId: string,
  stored: Pick<ReadingDocument, 'lastSubchapterId' | 'readSubchapterIds' | 'lastVisited'> | null,
  existing: readonly string[],
): ReadingProgressView {
  if (stored === null) return { chapterId, lastSubchapterId: null, readSubchapterIds: [], lastVisited: null };
  const alive = new Set(existing);
  const read = new Set(stored.readSubchapterIds);
  return {
    chapterId,
    lastSubchapterId:
      stored.lastSubchapterId !== null && alive.has(stored.lastSubchapterId) ? stored.lastSubchapterId : null,
    readSubchapterIds: existing.filter((id) => read.has(id)),
    lastVisited: stored.lastVisited.toISOString(),
  };
}

/** `deleteChapter` calls this inside its transaction: the chapter's progress goes with it (CH-032). */
export async function deleteReadingOfChapter(db: Db, chapterId: string, session: ClientSession): Promise<void> {
  await db.collection<ReadingDocument>(READING_COLLECTION).deleteMany({ chapterId }, { session });
}
