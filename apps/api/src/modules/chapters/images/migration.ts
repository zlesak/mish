import { createHash } from 'node:crypto';
import { BSON, type Db, type Filter } from 'mongodb';
import { MAX_IMAGE_BYTES } from '@mish/content';
import { CHAPTERS_COLLECTION, CONTENT_WRITE_BSON_BUDGET } from '../chapter';
import { decodeDataUrl, imagesCollection, prepareImage, readImage, storeImage } from './image-store';

/**
 * DATA-005 (ADR 0007 R58): the data-URL images of stored chapters become chapter image files, and back.
 *
 * Loaded by apps/api/migrations/20261201000000-chapter-images.cjs from the app's `dist` (the migrations are plain
 * CommonJS without a build, so the image checks exist only here, in TypeScript). Both directions:
 *
 * - **bounded in memory**: one chapter at a time (a chapter is at most 16 MiB), the cursor fetches 2 at a time;
 * - **idempotent and resumable**: an image is found again by the SHA-256 of its stored bytes, it is linked to the
 *   chapter (`chapterIds`) before the chapter is rewritten, and only the chapters that still match are visited, so a
 *   crash at any point and a second run neither lose an image nor store one twice;
 * - the chapter's `version` does not change (the content means the same; an open editor must not conflict), and a
 *   chapter changed meanwhile (by an app still running the previous release) is read again.
 *
 * Images v1 accepted that fail today's checks (dimensions over 8192, a structure the metadata strip does not parse)
 * stay data URLs and are counted: the reader still shows them, and the next save asks the teacher to replace them
 * (422 on the block). No antivirus here: the migration runs before the app listens, clamd may not be up, and these
 * images were accepted by v1 (report V11-5).
 */

const imageBlock = (match: Record<string, unknown>) => ({
  'content.blocks': { $elemMatch: { type: 'image', ...match } },
});
/** Chapters that still have a data-URL image, or a block down() marked for restoring (`{ url: '', imageId }`). */
export const UP_FILTER = {
  $or: [
    imageBlock({ 'data.file.url': { $regex: '^data:' } }),
    imageBlock({ 'data.file.imageId': { $type: 'string' }, 'data.file.url': { $exists: true } }),
  ],
};
/** Chapters with an image by id alone (what down() turns back into data URLs). */
export const DOWN_FILTER = imageBlock({
  'data.file.imageId': { $type: 'string' },
  'data.file.url': { $exists: false },
});

interface Block {
  id: string;
  type: string;
  data: Record<string, unknown> & { file?: { url?: unknown; imageId?: unknown } };
}
interface ChapterRow {
  _id: string;
  version: number;
  ownerId: string | null;
  creatorId: string;
  content: { blocks: Block[] };
}

export interface MigrationReport {
  chapters: number;
  stored: number;
  reused: number;
  kept: number;
  /**
   * Chapters still changing after 5 attempts (a save each time between read and write): left as they were, by id, so
   * the operator can run the migration again (DEVCR-V11-5 R2-3). At most MAX_SKIPPED_IDS ids are listed.
   */
  skipped: string[];
}

const MAX_SKIPPED_IDS = 1000;
const skip = (report: MigrationReport, id: string) => {
  if (report.skipped.length < MAX_SKIPPED_IDS) report.skipped.push(id);
};

type Log = (message: string, fields: Record<string, unknown>) => void;

/** up(): data URLs → files (DATA-005). */
export async function migrateChapterImagesUp(
  db: Db,
  log: Log = () => undefined,
  /** Tests only: runs after a chapter was read and before it is written (a concurrent save in between). */
  hooks: { afterRead?: (chapterId: string) => Promise<void> } = {},
): Promise<MigrationReport> {
  const report: MigrationReport = { chapters: 0, stored: 0, reused: 0, kept: 0, skipped: [] };
  const chapters = db.collection<ChapterRow>(CHAPTERS_COLLECTION);
  const images = imagesCollection(db);
  const projection = { _id: 1, version: 1, ownerId: 1, creatorId: 1, content: 1 } as const;
  const cursor = chapters.find(UP_FILTER as Filter<ChapterRow>, { projection, batchSize: 2 }).sort({ _id: 1 });
  for await (let chapter of cursor) {
    // A chapter changed meanwhile is read again (at most a few times; then it is reported and stays for the next run).
    let settled = false;
    for (let attempt = 0; attempt < 5 && !settled; attempt++) {
      const byUrl = new Map<string, string | null>();
      const blocks: Block[] = [];
      let changed = false;
      for (const block of chapter.content.blocks) {
        const file = block.type === 'image' ? block.data.file : undefined;
        if (file === undefined) {
          blocks.push(block);
          continue;
        }
        if (typeof file.imageId === 'string' && file.url !== undefined) {
          // Marked by down(): the file still exists; back to the id alone.
          blocks.push({ ...block, data: { ...block.data, file: { imageId: file.imageId } } });
          changed = true;
          continue;
        }
        const url = typeof file.url === 'string' ? file.url : '';
        if (!url.startsWith('data:')) {
          blocks.push(block);
          continue;
        }
        if (!byUrl.has(url)) byUrl.set(url, await fileFor(url, chapter, report));
        const imageId = byUrl.get(url)!;
        if (imageId === null) {
          blocks.push(block); // kept as a data URL (see above)
          continue;
        }
        // Linked before the chapter is rewritten: a crash in between leaves a used image, never a lost one.
        await images.updateOne({ _id: imageId }, { $addToSet: { chapterIds: chapter._id } });
        const doc = await images.findOne({ _id: imageId }, { projection: { width: 1, height: 1 } });
        const size = doc?.width && doc.height ? { width: doc.width, height: doc.height } : {};
        blocks.push({ ...block, data: { ...block.data, ...size, file: { imageId } } });
        changed = true;
      }
      if (!changed) {
        settled = true;
        break;
      }
      await hooks.afterRead?.(chapter._id);
      const written = await chapters.updateOne(
        { _id: chapter._id, version: chapter.version },
        { $set: { 'content.blocks': blocks } },
      );
      if (written.matchedCount === 1) {
        report.chapters++;
        settled = true;
        break;
      }
      const again = await chapters.findOne({ _id: chapter._id }, { projection });
      if (again === null) {
        settled = true;
        break;
      }
      chapter = again;
    }
    if (!settled) skip(report, chapter._id);
  }
  log('chapter images migrated', { ...report });
  return report;

  async function fileFor(url: string, chapter: ChapterRow, r: MigrationReport): Promise<string | null> {
    const decoded = decodeDataUrl(url);
    const prepared =
      decoded && prepareImage(decoded.bytes, { policy: 'legacy', svg: decoded.type === 'image/svg+xml' });
    if (!prepared || !prepared.ok) {
      r.kept++;
      return null;
    }
    const sha256 = createHash('sha256').update(prepared.image.data).digest('hex');
    const existing = await images.findOne(
      { sha256, contentType: prepared.image.contentType },
      { projection: { _id: 1 } },
    );
    if (existing !== null) {
      r.reused++;
      return existing._id;
    }
    const stored = await storeImage(db, prepared.image, {
      uploaderId: chapter.ownerId ?? chapter.creatorId,
      origin: 'migration',
    });
    r.stored++;
    return stored._id;
  }
}

/**
 * down(): files → data URLs, for a rollback to a release before v1.1 (runbook deploy.md). The files stay (a second
 * up() finds them again). An image the previous release cannot take – over its 2 MiB per image, or past the chapter's
 * 16 MiB document – becomes `{ url: '', imageId }`: the previous reader skips it instead of failing on a block without
 * a URL, and up() restores the id. Counted in `kept`.
 */
export async function migrateChapterImagesDown(
  db: Db,
  log: Log = () => undefined,
  /** Tests only: runs after a chapter was read and before it is written (a concurrent save in between). */
  hooks: { afterRead?: (chapterId: string) => Promise<void> } = {},
): Promise<MigrationReport> {
  const report: MigrationReport = { chapters: 0, stored: 0, reused: 0, kept: 0, skipped: [] };
  const chapters = db.collection<ChapterRow>(CHAPTERS_COLLECTION);
  const images = imagesCollection(db);
  const cursor = chapters.find(DOWN_FILTER as Filter<ChapterRow>, { batchSize: 2 }).sort({ _id: 1 });
  for await (let chapter of cursor) {
    // Written conditionally on the version read (the runbook runs this in the live app): a save in between is read
    // again, never overwritten (DEVCR-V11-5 NIT-1). At most a few times; a chapter still changing stays for a rerun.
    let settled = false;
    for (let attempt = 0; attempt < 5 && !settled; attempt++) {
      let size = BSON.calculateObjectSize(chapter);
      let kept = 0;
      const blocks: Block[] = [];
      for (const block of chapter.content.blocks) {
        const file = block.type === 'image' ? block.data.file : undefined;
        if (file === undefined || typeof file.imageId !== 'string' || file.url !== undefined) {
          blocks.push(block);
          continue;
        }
        const { width: _w, height: _h, ...data } = block.data;
        const meta = await images.findOne({ _id: file.imageId });
        let url = '';
        if (meta !== null && meta.bytes <= MAX_IMAGE_BYTES) {
          const candidate = `data:${meta.contentType};base64,${(await readImage(db, meta._id)).toString('base64')}`;
          if (size + candidate.length <= CONTENT_WRITE_BSON_BUDGET) {
            url = candidate;
            size += candidate.length;
          }
        }
        if (url === '') kept++;
        blocks.push({ ...block, data: { ...data, file: url === '' ? { url, imageId: file.imageId } : { url } } });
      }
      await hooks.afterRead?.(chapter._id);
      const written = await chapters.updateOne(
        { _id: chapter._id, version: chapter.version },
        { $set: { 'content.blocks': blocks } },
      );
      if (written.matchedCount === 1) {
        report.chapters++;
        report.kept += kept;
        settled = true;
        break;
      }
      const again = await chapters.findOne({ _id: chapter._id });
      if (again === null) {
        settled = true;
        break;
      }
      chapter = again;
    }
    // Still changing: it keeps its ids (the previous release cannot show its images); reported for a rerun.
    if (!settled) skip(report, chapter._id);
  }
  log('chapter images restored as data URLs', { ...report });
  return report;
}
