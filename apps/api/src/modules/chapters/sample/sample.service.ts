import { Inject, Injectable, Optional } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import type { Readable } from 'node:stream';
import type { ChapterContent, MainArea } from '@mish/content';
import {
  err,
  KIT_AUDIT,
  KIT_MONGO,
  ok,
  transact,
  TransactionAbort,
  versionProblem,
  type AppError,
  type AuditLog,
  type Result,
} from '@mish/service-kit';
import { PublicModels, type PublicFile, type PublicModel } from '../../models';
import { CHAPTERS_COLLECTION, type ChapterDocument, type SubchapterModel } from '../chapter';
import { ImagesService } from '../images';
import {
  auditSample,
  clearSample,
  contentImageIds,
  SAMPLE_ID,
  sampleMarks,
  type PublicSampleInput,
  type PublicSampleMarkView,
} from './sample';

/** chapter.yaml `PublicSample`: no ids of people, no state, version or dates. */
export interface PublicSampleView {
  readonly name: string;
  readonly description: string | null;
  readonly content: ChapterContent;
  readonly mainModelId: string;
  readonly subchapterModels: readonly SubchapterModel[];
  readonly mainAreas: readonly MainArea[];
  readonly models: readonly PublicModel[];
}

export interface PublicImage {
  readonly stream: Readable;
  readonly bytes: number;
  readonly contentType: string;
  readonly sha256: string;
}

/**
 * Marking the public sample and reading it without an account. Every read without an account starts at `current()`: the
 * mark and a published chapter, decided again on each request, so unmarking, unpublishing and deleting end it at once.
 */
@Injectable()
export class PublicSampleService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly images: ImagesService,
    // Without the models module's part nothing of a model is public.
    @Optional() private readonly models?: PublicModels,
  ) {}

  private chapters() {
    return this.mongo.db().collection<ChapterDocument>(CHAPTERS_COLLECTION);
  }

  /** The sample chapter, null when there is none. */
  async current(): Promise<ChapterDocument | null> {
    const mark = await sampleMarks(this.mongo.db()).findOne({ _id: SAMPLE_ID });
    if (mark === null) return null;
    return this.chapters().findOne({ _id: mark.chapterId, state: 'published' });
  }

  async view(): Promise<PublicSampleView | null> {
    const chapter = await this.current();
    if (chapter === null) return null;
    return {
      name: chapter.name,
      description: chapter.description,
      content: chapter.content,
      mainModelId: chapter.mainModelId,
      subchapterModels: chapter.subchapterModels.map((s) => ({
        headingBlockId: s.headingBlockId,
        modelId: s.modelId,
      })),
      mainAreas: chapter.mainAreas ?? [],
      models: (await this.models?.publishedModels(chapter.modelIds)) ?? [],
    };
  }

  /** A picture the sample's content shows now. */
  async image(imageId: string): Promise<PublicImage | null> {
    const chapter = await this.current();
    if (chapter === null || !contentImageIds(chapter).has(imageId)) return null;
    const image = await this.images.get(imageId);
    if (image === null) return null;
    return {
      stream: this.images.openDownload(image._id),
      bytes: image.bytes,
      contentType: image.contentType,
      sha256: image.sha256,
    };
  }

  /** A file of a model the sample's chapter shows now. */
  async modelFile(modelId: string, fileId: string): Promise<PublicFile | null> {
    const chapter = await this.current();
    if (chapter === null || !chapter.modelIds.includes(modelId)) return null;
    return (await this.models?.openFile(modelId, fileId)) ?? null;
  }

  async markView(chapter: Pick<ChapterDocument, '_id'>): Promise<PublicSampleMarkView> {
    const now = await this.current();
    return {
      sample: now?._id === chapter._id,
      current: now === null ? null : { chapterId: now._id, name: now.name },
    };
  }

  /** setChapterPublicSample: only a published chapter, over the version the administrator saw; replaces the sample. */
  async mark(chapter: ChapterDocument, input: PublicSampleInput): Promise<Result<PublicSampleMarkView, AppError>> {
    if (chapter.version !== input.version) return err(versionProblem(chapter));
    if (chapter.state !== 'published') {
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/version', code: 'CHAPTER_NOT_PUBLISHED' }] });
    }
    const done = await transact(this.mongo, async (session) => {
      // A write of the chapter document: unpublishing or deleting it at the same time conflicts with this.
      const marked = await this.chapters().findOneAndUpdate(
        { _id: chapter._id, version: input.version, state: 'published' },
        { $inc: { sampleSync: 1 } },
        { session },
      );
      if (marked === null) {
        throw new TransactionAbort(versionProblem(await this.chapters().findOne({ _id: chapter._id }, { session })));
      }
      const marks = sampleMarks(this.mongo.db());
      const before = await marks.findOne({ _id: SAMPLE_ID }, { session });
      const other =
        before === null || before.chapterId === chapter._id
          ? null
          : await this.chapters().findOne({ _id: before.chapterId }, { session, projection: { name: 1 } });
      await marks.replaceOne(
        { _id: SAMPLE_ID },
        { chapterId: chapter._id, markedAt: new Date() },
        { upsert: true, session },
      );
      return { other, already: before?.chapterId === chapter._id };
    });
    if (!done.ok) return done;
    const { other, already } = done.value;
    if (other !== null)
      this.audit.record({ action: 'chapter.unpublish-sample', outcome: 'success', entity: auditSample(other) });
    if (!already)
      this.audit.record({ action: 'chapter.publish-sample', outcome: 'success', entity: auditSample(chapter) });
    return ok({ sample: true, current: { chapterId: chapter._id, name: chapter.name } });
  }

  /** deleteChapterPublicSample. A chapter that is not the sample stays as it is (the same answer). */
  async unmark(chapter: ChapterDocument): Promise<void> {
    if (await clearSample(this.mongo.db(), chapter._id))
      this.audit.record({ action: 'chapter.unpublish-sample', outcome: 'success', entity: auditSample(chapter) });
  }
}
