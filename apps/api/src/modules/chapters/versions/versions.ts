import type { ClientSession, Collection, Db, FindCursor } from 'mongodb';
import type { ChapterDocument } from '../chapter';
import {
  CHAPTER_VERSIONS_COLLECTION,
  contentImageIds,
  currentFacts,
  MAX_CHAPTER_VERSIONS,
  VERSION_TTL_MS,
  versionId,
  type ChapterVersionDocument,
  type VersionFacts,
} from './version';

export const versionsCollection = (db: Db): Collection<ChapterVersionDocument> =>
  db.collection<ChapterVersionDocument>(CHAPTER_VERSIONS_COLLECTION);

/**
 * A version is live until its `expireAt` (the TTL monitor deletes it within a minute or so after); a named one has none
 * (CH-080) and the TTL index passes it by.
 */
const live = (now: Date) => ({ $or: [{ expireAt: null }, { expireAt: { $gt: now } }] });

const expiry = (replacedAt: Date, label: string | null): Date | null =>
  label === null ? new Date(replacedAt.getTime() + VERSION_TTL_MS) : null;

/**
 * CH-042, in a save's transaction (`session` is required): the chapter's state before this save becomes a version, with
 * its name if it has one; of the versions without a name only the 20 newest stay. A save that aborts takes both writes
 * with it.
 */
export async function recordVersion(
  db: Db,
  session: ClientSession,
  before: ChapterDocument,
  now = new Date(),
): Promise<void> {
  const versions = versionsCollection(db);
  const facts = currentFacts(before);
  await versions.insertOne(
    {
      _id: versionId(before._id, before.version),
      chapterId: before._id,
      ...facts,
      description: before.description,
      content: before.content,
      mainModelId: before.mainModelId,
      subchapterModels: before.subchapterModels,
      mainAreas: before.mainAreas ?? [],
      imageIds: contentImageIds(before.content),
      replacedAt: now,
      expireAt: expiry(now, facts.label),
    },
    { session },
  );
  const stale = await versions
    .find(
      { chapterId: before._id, label: null },
      { session, projection: { _id: 1 }, sort: { version: -1 }, skip: MAX_CHAPTER_VERSIONS },
    )
    .toArray();
  if (stale.length > 0) await versions.deleteMany({ _id: { $in: stale.map((v) => v._id) } }, { session });
}

/** CH-042: in deleteChapter's transaction, the history goes with the chapter. */
export async function deleteVersionsOfChapter(db: Db, chapterId: string, session: ClientSession): Promise<void> {
  await versionsCollection(db).deleteMany({ chapterId }, { session });
}

/** What a list of versions leaves out: the content and what belongs to it. */
const WITHOUT_CONTENT = { content: 0, subchapterModels: 0, mainAreas: 0, imageIds: 0 } as const;

/** listChapterVersions: the newest first, without content. */
export async function listVersions(
  db: Db,
  chapterId: string,
  page: number,
  size: number,
  now = new Date(),
): Promise<{ total: number; elements: VersionFacts[] }> {
  const where = { chapterId, ...live(now) };
  const versions = versionsCollection(db);
  const [elements, total] = await Promise.all([
    versions
      .find(where, { projection: WITHOUT_CONTENT })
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

/** CH-080: how many versions of the history other than `except` have a name. */
export function countNamedVersions(db: Db, chapterId: string, except: number, session: ClientSession): Promise<number> {
  return versionsCollection(db).countDocuments(
    { chapterId, label: { $type: 'string' }, version: { $ne: except } },
    { session },
  );
}

/**
 * CH-080: gives a live version its name, or takes it away (`null`): a named one does not expire, one without a name
 * again expires 180 days after it was replaced. Null where the history has no such version.
 */
export async function labelVersion(
  db: Db,
  session: ClientSession,
  chapterId: string,
  version: number,
  label: string | null,
  now = new Date(),
): Promise<VersionFacts | null> {
  const versions = versionsCollection(db);
  const found = await versions.findOne(
    { _id: versionId(chapterId, version), ...live(now) },
    { session, projection: WITHOUT_CONTENT },
  );
  if (found === null) return null;
  await versions.updateOne(
    { _id: found._id },
    { $set: { label, expireAt: expiry(found.replacedAt, label) } },
    { session },
  );
  return { ...found, label };
}

/**
 * #388: every block id the chapter's history holds (at most 30 versions, so read whole; an expired version not yet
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
