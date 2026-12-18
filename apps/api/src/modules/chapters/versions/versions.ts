import type { ClientSession, Collection, Db, FindCursor } from 'mongodb';
import type { ChapterDocument } from '../chapter';
import {
  CHAPTER_VERSIONS_COLLECTION,
  contentImageIds,
  MAX_CHAPTER_VERSIONS,
  VERSION_TTL_MS,
  versionId,
  type ChapterVersionDocument,
} from './version';

export const versionsCollection = (db: Db): Collection<ChapterVersionDocument> =>
  db.collection<ChapterVersionDocument>(CHAPTER_VERSIONS_COLLECTION);

/** A version is live until its `expireAt` (the TTL monitor deletes it within a minute or so after). */
const live = (now: Date) => ({ expireAt: { $gt: now } });

/**
 * CH-042, in a save's transaction (`session` is required): the chapter's state before this save becomes a version,
 * then only the 20 newest versions of the chapter stay. A save that aborts takes both writes with it.
 */
export async function recordVersion(
  db: Db,
  session: ClientSession,
  before: ChapterDocument,
  now = new Date(),
): Promise<void> {
  const versions = versionsCollection(db);
  await versions.insertOne(
    {
      _id: versionId(before._id, before.version),
      chapterId: before._id,
      version: before.version,
      name: before.name,
      content: before.content,
      imageIds: contentImageIds(before.content),
      // A chapter saved before PV-13 has no record of its last saver (D8: none exists; a fallback, not a migration).
      savedBy: before.savedBy ?? before.creatorId,
      savedAt: before.savedAt ?? before.updated,
      expireAt: new Date(now.getTime() + VERSION_TTL_MS),
    },
    { session },
  );
  const stale = await versions
    .find(
      { chapterId: before._id },
      { session, projection: { _id: 1 }, sort: { version: -1 }, skip: MAX_CHAPTER_VERSIONS },
    )
    .toArray();
  if (stale.length > 0) await versions.deleteMany({ _id: { $in: stale.map((v) => v._id) } }, { session });
}

/** CH-042: in deleteChapter's transaction, the history goes with the chapter. */
export async function deleteVersionsOfChapter(db: Db, chapterId: string, session: ClientSession): Promise<void> {
  await versionsCollection(db).deleteMany({ chapterId }, { session });
}

/** listChapterVersions: the newest first, without content. */
export async function listVersions(
  db: Db,
  chapterId: string,
  page: number,
  size: number,
  now = new Date(),
): Promise<{ total: number; elements: Omit<ChapterVersionDocument, 'content'>[] }> {
  const where = { chapterId, ...live(now) };
  const versions = versionsCollection(db);
  const [elements, total] = await Promise.all([
    versions
      .find(where, { projection: { content: 0 } })
      .sort({ version: -1 })
      .skip(page * size)
      .limit(size)
      .toArray(),
    versions.countDocuments(where),
  ]);
  return { total, elements };
}

/** getChapterVersion / restore: one live version of the chapter, or null. */
export function findVersion(
  db: Db,
  chapterId: string,
  version: number,
  now = new Date(),
): Promise<ChapterVersionDocument | null> {
  return versionsCollection(db).findOne({ _id: versionId(chapterId, version), ...live(now) });
}

/**
 * #388: every block id the chapter's history holds (at most 20 versions, so read whole; an expired version not yet
 * deleted counts too). An import gives its blocks ids outside these, so an id never names two subchapters.
 */
export async function blockIdsInHistory(db: Db, chapterId: string): Promise<Set<string>> {
  const ids = await versionsCollection(db).distinct('content.blocks.id', { chapterId });
  return new Set(ids as string[]);
}

/** CH-045: which of `imageIds` a live version still uses (the image cleanup keeps them). */
export async function imagesHeldByHistory(db: Db, imageIds: readonly string[], now = new Date()): Promise<Set<string>> {
  if (imageIds.length === 0) return new Set();
  const held = await versionsCollection(db).distinct('imageIds', { imageIds: { $in: [...imageIds] }, ...live(now) });
  return new Set(held as string[]);
}

/**
 * #347 (CH-044): the chapter of each live version holding the image, on the `imageIds` index (hinted), with only
 * `chapterId` sent back. A cursor, so the caller stops at the first chapter it may read the history of.
 */
export function chaptersHoldingInHistory(db: Db, imageId: string, now = new Date()): FindCursor<{ chapterId: string }> {
  return versionsCollection(db)
    .find({ imageIds: imageId, ...live(now) }, { hint: 'imageIds', batchSize: HISTORY_HOLDERS_BATCH })
    .project<{ chapterId: string }>({ _id: 0, chapterId: 1 });
}

/** How many holders' chapters `canDownload` checks per chapters query (the cursor's batch). */
export const HISTORY_HOLDERS_BATCH = 100;
