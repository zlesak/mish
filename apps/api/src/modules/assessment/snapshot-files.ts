import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO } from '@mish/service-kit';
import { AttemptSnapshotFiles } from '../models';
import { ATTEMPTS_COLLECTION, RESULTS_COLLECTION, type AttemptDocument, type ResultDocument } from './attempt';

/**
 * The `models` port AttemptSnapshotFiles = the matrix condition `attempt-snapshot` (FILE-028, ADR 0007 R64, S8): an
 * attempt (any state) or a result OF THIS USER whose snapshot of a texture question over THIS MODEL names exactly
 * this file, as the viewer file (`model.fileId`) or a texture file (`model.textures[].textureFileId`). Read only; it
 * returns a boolean and nothing of the snapshot (the key and area colours stay here). Both queries start from the
 * user (indexes attempts_number and results_user), so they only scan the caller's own attempts and results.
 */
@Injectable()
export class AttemptSnapshotFilesImpl extends AttemptSnapshotFiles {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {
    super();
  }

  override async hasSnapshotFile(sub: string, modelId: string, fileId: string): Promise<boolean> {
    const db = this.mongo.db();
    const names = (prefix: string) => ({
      [`${prefix}.modelId`]: modelId,
      $or: [{ [`${prefix}.fileId`]: fileId }, { [`${prefix}.textures.textureFileId`]: fileId }],
    });
    const attempt = await db
      .collection<AttemptDocument>(ATTEMPTS_COLLECTION)
      .countDocuments({ userId: sub, 'snapshot.questions': { $elemMatch: names('model') } }, { limit: 1 });
    if (attempt > 0) return true;
    const result = await db
      .collection<ResultDocument>(RESULTS_COLLECTION)
      .countDocuments({ userId: sub, items: { $elemMatch: names('question.model') } }, { limit: 1 });
    return result > 0;
  }
}

/**
 * Provides AttemptSnapshotFiles app-wide. Global, so ModelsModule gets it without importing `assessment` (which imports
 * `quizzes`, which imports `models`): the dependencies stay one-way. Depends only on Mongo; AssessmentModule imports it.
 */
@Global()
@Module({
  providers: [{ provide: AttemptSnapshotFiles, useClass: AttemptSnapshotFilesImpl }],
  exports: [AttemptSnapshotFiles],
})
export class AttemptSnapshotFilesModule {}
