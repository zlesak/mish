import type { ClientSession, Db } from 'mongodb';
import { z } from 'zod';
import type { ChapterDocument } from '../chapter';

/**
 * The public sample chapter: the one chapter someone without an account may read. One document at most (`_id`
 * `sample`), so there is never a second sample; without it nothing is public.
 */
export const PUBLIC_SAMPLE_COLLECTION = 'chapters_public_sample';
export const SAMPLE_ID = 'sample';

export interface PublicSampleMark {
  _id: typeof SAMPLE_ID;
  chapterId: string;
  markedAt: Date;
}

export const sampleMarks = (db: Db) => db.collection<PublicSampleMark>(PUBLIC_SAMPLE_COLLECTION);

/** In the transaction that unpublishes or deletes a chapter: it is no longer the sample. True when it was. */
export async function clearSample(db: Db, chapterId: string, session?: ClientSession): Promise<boolean> {
  const removed = await sampleMarks(db).deleteOne({ _id: SAMPLE_ID, chapterId }, session ? { session } : {});
  return removed.deletedCount === 1;
}

export const auditSample = (chapter: Pick<ChapterDocument, '_id' | 'name'>) => ({
  type: 'chapter',
  id: chapter._id,
  name: chapter.name,
});

/** setChapterPublicSample: the version the administrator saw, and her word that the material may be public. */
export const publicSampleInputSchema = z.strictObject({
  version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  rightsConfirmed: z.literal(true),
});
export type PublicSampleInput = z.infer<typeof publicSampleInputSchema>;

export interface PublicSampleMarkView {
  /** This chapter is the public sample. */
  readonly sample: boolean;
  /** The chapter that is the sample now (this one or another); null = none. */
  readonly current: { readonly chapterId: string; readonly name: string } | null;
}

/** The image ids the chapter's content uses now (not those of its history). */
export const contentImageIds = (chapter: Pick<ChapterDocument, 'content'>): Set<string> =>
  new Set(
    chapter.content.blocks.flatMap((b) =>
      b.type === 'image' && 'imageId' in b.data.file ? [b.data.file.imageId] : [],
    ),
  );
