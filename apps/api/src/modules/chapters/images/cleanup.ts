import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ObjectId, type GridFSFile } from 'mongodb';
import { CleanupRegistry, type CleanupTask } from '@mish/service-kit';
import { CHAPTER_IMAGES_BUCKET, UNUSED_IMAGE_TTL_MS } from './image';
import { deleteImageFile, imagesCollection } from './image-store';
import { imagesHeldByHistory } from '../versions/versions';

export const IMAGE_CLEANUP = 'chapters.unused-images';
/** A GridFS file without a record younger than this may still be between its upload and its record (one request). */
const ORPHAN_MS = 3600_000;
/** At most this many images per run (the task runs again on the next tick). */
const BATCH = 500;

/**
 * FILE-027: deletes images no chapter uses for 24 h (since upload, or since a chapter stopped using them), and GridFS
 * files without a record (a crash between storing and recording). The record goes first, in one conditional delete
 * that still requires `chapterIds` empty: a chapter save that links the image in its transaction meanwhile either
 * wins (the delete matches nothing) or loses with a write conflict and then finds the image gone (422 IMAGE_NOT_FOUND),
 * so an image a chapter uses is never deleted. Its bytes follow; a failure there leaves an orphan for the next run.
 *
 * CH-045 (PV-13): an image a live version of a chapter's history uses counts as used, so restoring that version finds
 * it. Such an image always got there while a chapter used it (the save that made the version unlinked it and set
 * `releasedAt` in the same transaction), so it cannot become history-held between the check and the delete without
 * a fresh `releasedAt`, which the conditional delete then refuses. Candidates are read in pages, so history-held
 * images never fill the batch and starve the others.
 */
export function imageCleanupTask(now: () => Date = () => new Date()): CleanupTask {
  return {
    name: IMAGE_CLEANUP,
    async run({ db, signal }) {
      let removed = 0;
      const images = imagesCollection(db);
      const cutoff = new Date(now().getTime() - UNUSED_IMAGE_TTL_MS);
      const unused = {
        chapterIds: { $size: 0 },
        $or: [{ releasedAt: { $lt: cutoff } }, { releasedAt: { $exists: false }, created: { $lt: cutoff } }],
      };
      let after: string | null = null;
      while (removed < BATCH) {
        const page = await images
          .find(after === null ? unused : { ...unused, _id: { $gt: after } }, {
            projection: { _id: 1 },
            sort: { _id: 1 },
            limit: BATCH,
          })
          .toArray();
        if (page.length === 0) break;
        after = page[page.length - 1]!._id;
        const held = await imagesHeldByHistory(
          db,
          page.map((c) => c._id),
          now(),
        );
        for (const { _id } of page) {
          if (signal.aborted) return removed;
          if (held.has(_id)) continue;
          const deleted = await images.deleteOne({ _id, ...unused });
          if (deleted.deletedCount === 0) continue; // linked meanwhile
          await deleteImageFile(db, _id);
          removed++;
        }
        if (page.length < BATCH) break;
      }
      // Orphans: GridFS files without a record, then chunks without a file (a store cut short), in pages.
      const files = db.collection<GridFSFile>(`${CHAPTER_IMAGES_BUCKET}.files`);
      const old = new Date(now().getTime() - ORPHAN_MS);
      let page: ObjectId[] = [];
      const sweep = async () => {
        const ids = page.map((id) => id.toHexString());
        page = [];
        const known = new Set(
          (await images.find({ _id: { $in: ids } }, { projection: { _id: 1 } }).toArray()).map((d) => d._id),
        );
        for (const id of ids) {
          if (known.has(id)) continue;
          await deleteImageFile(db, id);
          removed++;
        }
      };
      for await (const f of files.find({ uploadDate: { $lt: old } }, { projection: { _id: 1 } })) {
        if (signal.aborted) return removed;
        page.push(f._id as ObjectId);
        if (page.length >= BATCH) await sweep();
      }
      if (page.length > 0) await sweep();
      const chunks = db.collection<{ files_id: ObjectId }>(`${CHAPTER_IMAGES_BUCKET}.chunks`);
      const oldId = ObjectId.createFromTime(Math.floor(old.getTime() / 1000));
      for (const fileId of await chunks.distinct('files_id', { files_id: { $lt: oldId } })) {
        if (signal.aborted) return removed;
        if ((await files.countDocuments({ _id: fileId }, { limit: 1 })) > 0) continue;
        await chunks.deleteMany({ files_id: fileId });
        removed++;
      }
      return removed;
    },
  };
}

@Injectable()
export class ImageCleanup implements OnModuleInit {
  constructor(private readonly registry: CleanupRegistry) {}
  onModuleInit(): void {
    this.registry.register(imageCleanupTask());
  }
}
