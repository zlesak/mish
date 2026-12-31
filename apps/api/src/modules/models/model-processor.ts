import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type Db, type MongoClient } from 'mongodb';
import { DomainEventPublisher, toProblem, type Problem, withTransaction } from '@mish/service-kit';
import { draftTextures, relinkTextures, replacedFiles, uploadIdsOf } from '@mish/model-files';
import { OperationFailedError, OperationsService, type OperationContext } from '../operations';
import { deleteFiles, readAll } from './file-store';
import {
  MODELS_COLLECTION,
  NOT_IN_USE,
  modelLocation,
  previousFileIds,
  toObjectId,
  UPLOADS_COLLECTION,
  type ModelDocument,
  type ModelPicture,
  type PictureView,
  type UploadDocument,
} from './model';
import { readCsvs, storedTree } from './tree-files';
import { decideTreeSwitch, releasableFiles } from './tree-switch';
import { deletePictureFiles, releasePicture, removePicture } from './pictures/picture-store';
import { AttemptSnapshotFiles, type SnapshotTransaction } from './ports';
import { ModelConversion, type ConversionOutcome } from './processing/convert/conversion';

export interface ProcessingPayload {
  readonly modelId: string;
  /** First upload (the model is removed when processing fails) or a replacement (the old files stay). */
  readonly mode: 'create' | 'replace';
}

const PROCESSING_ATTEMPTS = 3;

/**
 * The worker's side of a model: the `model-processing` operation, its compensation and the removal of the files a
 * switch released. It runs on the worker's own pool (`ctx.db`, `ctx.client`), never on the one of the requests.
 */
@Injectable()
export class ModelProcessor implements OnModuleInit {
  constructor(
    private readonly operations: OperationsService,
    private readonly conversion: ModelConversion,
    // The `assessment` port (MOD-026): without it a replacement keeps the old tree.
    @Optional() @Inject(AttemptSnapshotFiles) private readonly snapshots?: AttemptSnapshotFiles,
  ) {}

  onModuleInit(): void {
    this.operations.registerKind<ProcessingPayload>('model-processing', {
      cancellable: false,
      maxAttempts: PROCESSING_ATTEMPTS,
      run: (ctx) => this.process(ctx),
      onFailed: (failed) => this.failProcessing(failed),
    });
  }

  private models(db: Db): Collection<ModelDocument> {
    return db.collection<ModelDocument>(MODELS_COLLECTION);
  }

  private uploads(db: Db): Collection<UploadDocument> {
    return db.collection<UploadDocument>(UPLOADS_COLLECTION);
  }

  /**
   * model-processing (MOD-002, FILE-010, MOD-008): read the CSVs, refuse bad rows with their line numbers, derive the
   * textures and areas once, then switch the model to the new tree in ONE fenced transaction (W7: a stale attempt
   * commits nothing). Old files are deleted only after the switch; a crash in between leaves released uploads that
   * the cleanup removes (AS-06).
   */
  private async process(ctx: OperationContext<ProcessingPayload>) {
    const { modelId, mode } = ctx.payload;
    const oid = new ObjectId(modelId);
    const models = this.models(ctx.db);
    const uploads = this.uploads(ctx.db);
    const model = await models.findOne({ _id: oid });
    if (model === null || model.pending === null || model.pending.operationId !== ctx.operationId) {
      // The model was deleted meanwhile (#262), or the clean-up of this operation released it while a stale attempt
      // still ran. A switch or a compensation by an attempt ends the operation with it, so no later run gets here (#566).
      await this.releaseIfDeleted(ctx.db, modelId);
      throw new OperationFailedError({ code: 'NOT_FOUND' });
    }
    const tree = model.pending.files;
    const ids = uploadIdsOf(tree);
    const files = new Map(
      (await uploads.find({ _id: { $in: ids.map((i) => new ObjectId(i)) } }).toArray()).map((u) => [
        u._id.toHexString(),
        u,
      ]),
    );

    await ctx.progress(10, 'CSV');
    // A create has no files yet; a replacement's kept files are not checked for colours again.
    const kept = new Set(model.fileIds);
    const csv = await readCsvs(tree, files, (id) => readAll(ctx.db, new ObjectId(id)), kept);
    if (!csv.ok) {
      // With the compensation: without its `pending` a later run could not tell why it failed (#566).
      await this.failProcessing({
        ...ctx,
        error: toProblem(csv.error),
        record: (session) => ctx.fail(session, csv.error),
      });
      throw new OperationFailedError(csv.error);
    }
    const csvText = csv.value;

    await ctx.progress(60, 'TEXTURES');
    const root = storedTree(tree, files);
    // MOD-029…031 (R88): the new textures and areas keep the ids of the ones they pair with (a first upload has none:
    // every id is new); the teacher's mapping (checked by updateModel) is applied here, where the ids are given.
    const textures = relinkTextures(
      mode === 'replace' ? model : null,
      draftTextures(
        root,
        (id) => csvText.get(id) ?? null,
        (id) => files.get(id)?.fileName ?? null,
        replacedFiles(tree),
      ),
      { newId: randomUUID, areaMapping: model.pending.areaMapping ?? [] },
    );

    // CONVERT (ADR 0005 R28/R29, M2-12): in a worker thread; a failure is a warning, the model keeps its original.
    await ctx.progress(70, 'CONVERT');
    // MOD-023: a kept model file (MOD-022) is not converted again; its GLB (or its "nothing to convert") stays.
    const keptRoot = tree.uploadId === model.files?.id;
    const reusable = keptRoot && (model.viewerFileId != null || (model.conversionWarning ?? null) === null);
    const conversion: ConversionOutcome = reusable
      ? { viewerFileId: model.viewerFileId ?? null, warning: model.conversionWarning ?? null }
      : await this.conversion.convert(
          ctx,
          { id: modelId, ownerId: model.ownerId ?? model.creatorId },
          root,
          files.get(tree.uploadId),
        );
    // The converted file belongs to the model like the tree's files: downloads (FILE-019), release and delete.
    const fileIds = conversion.viewerFileId === null ? ids : [...ids, conversion.viewerFileId];
    const oldIds = model.fileIds.filter((id) => !fileIds.includes(id));
    // common.yaml ModelProcessingResult: the warnings the teacher should see (the model itself is ready).
    const outcome = {
      resource: { type: 'model' as const, id: modelId, location: modelLocation(modelId) },
      result: { warnings: conversion.warning === null ? [] : [conversion.warning] },
    };

    await ctx.progress(90, 'SAVE');
    const switched = await withTransaction(ctx.client, async (session) => {
      await ctx.fence(session);
      // `model` still has the picture and the view: no save changes them while files are processed (MOD-041).
      const { picture, pictureView } = switchedPicture(model, root.id, textures.mainTexture?.textureFileId);
      const dropped = model.picture && model.picture.id !== picture?.id ? model.picture.id : undefined;
      const after = await models.findOneAndUpdate(
        { _id: oid, 'pending.operationId': ctx.operationId },
        {
          $set: {
            files: root,
            fileIds,
            viewerFileId: conversion.viewerFileId,
            conversionWarning: conversion.warning,
            mainTexture: textures.mainTexture,
            otherTextures: [...textures.otherTextures],
            hasTextures: textures.hasTextures,
            picture,
            pictureView,
            processingState: 'ready',
            processingOperationId: null,
            pending: null,
            failedReplacement: null,
          },
        },
        { session, returnDocument: 'after' },
      );
      if (after === null) return null;
      // MOD-022 keeps files across a replacement, so a file dropped now may still be part of an older tree (MOD-020):
      // it stays retained for that tree's snapshots, never released. Read from the switched document, inside this
      // transaction: the daily cleanup (MOD-027) may have dropped an older tree since `model` was read.
      const olderIds = new Set(previousFileIds(after));
      const releasable = releasableFiles(oldIds, olderIds);
      // MOD-020 / MOD-026 (R64, R89): the old tree is kept when a quiz uses the model OR any attempt or result names
      // a file the switch would release (a quiz deleted before the replacement leaves its results). Decided in this
      // transaction on the switched document: the usage consumer writes the same document, so a concurrent
      // QuizModelsChanged conflicts with the switch and one of them retries. Without the `assessment` port the tree
      // is kept (fail closed, ports.ts): a file a result may show is never deleted on a guess.
      const usedByQuiz = (after.usage.quizzes ?? []).length > 0;
      // The port is asked only while its answer can change the decision.
      const named = !usedByQuiz && (await this.namedBySnapshot(modelId, releasable, { db: ctx.db, session }));
      const { retain, retained, released } = decideTreeSwitch({
        oldIds,
        olderIds,
        usedByQuiz,
        namedBySnapshot: named,
      });
      if (retain) {
        // The whole old tree (PreviousTree.fileIds: every stored file of it), also the files the new tree keeps
        // (MOD-022): when a later replacement drops one of them, this tree still holds it.
        await models.updateOne(
          { _id: oid },
          {
            $push: {
              previousTrees: {
                version: after.version,
                fileIds: [...model.fileIds],
                files: model.files,
                retainedAt: new Date(),
              },
            },
          },
          { session },
        );
      }
      if (retained.length > 0)
        await uploads.updateMany(
          { _id: { $in: retained.map((i) => new ObjectId(i)) } },
          { $set: { modelId, state: 'retained' } },
          { session },
        );
      if (released.length > 0)
        // MOD-008: otherwise the old tree is released (deleted only after the switch), the new one belongs to the
        // model.
        await uploads.updateMany(
          { _id: { $in: released.map((i) => new ObjectId(i)) } },
          { $set: { modelId: null, state: 'released', expiresAt: new Date(0) } },
          { session },
        );
      // The worker's own pool (bulkhead): the outbox write goes through the session of that client.
      await new DomainEventPublisher(ctx.db).publish(session, {
        type: 'ModelChanged',
        version: 1,
        aggregate: { type: 'model', id: modelId },
        data: { modelId, name: after.name, state: after.state, version: after.version, ownerId: after.ownerId },
      });
      if (dropped !== undefined) await removePicture(ctx.db, session, dropped);
      await ctx.succeed(session, outcome);
      return { after, retain, releasable: released, dropped };
    });
    if (switched === null) {
      await this.releaseIfDeleted(ctx.db, modelId);
      throw new OperationFailedError({ code: 'NOT_FOUND' });
    }
    // The switch is committed: a failure from here on must not make the queue run the processing again (#262). What
    // stays released is removed by the cleanup (released uploads have expired, AS-06).
    // eslint-disable-next-line mish/no-dropped-rejection -- the cleanup removes what stays, see above
    if (!switched.retain) await this.deleteReleased(ctx.db, switched.releasable).catch(() => undefined);
    if (switched.dropped !== undefined) await deletePictureFiles(ctx.db, [switched.dropped]);
    return outcome;
  }

  /** MOD-026: whether an attempt or result names one of the files; null without the port (kept, fail closed). */
  private async namedBySnapshot(modelId: string, fileIds: readonly string[], tx: SnapshotTransaction) {
    if (fileIds.length === 0) return false;
    return this.snapshots === undefined ? null : this.snapshots.anySnapshotFile(modelId, fileIds, tx);
  }

  /**
   * FILE-006/007 after a switch: each released upload is removed only while it is still released (conditional, like
   * the cleanup), then its file. Anything left (a crash here, a failed file delete) is removed by the cleanup: released
   * uploads have expired, and a file without its upload document is an orphan (AS-06).
   */
  async deleteReleased(db: Db, ids: readonly string[]): Promise<void> {
    for (const id of ids) {
      const oid = toObjectId(id);
      if (oid === null) continue;
      const gone = await this.uploads(db).findOneAndDelete({ _id: oid, modelId: null, state: 'released' });
      if (gone !== null) await deleteFiles(db, [id]);
    }
  }

  /**
   * An attempt that finds the model gone or no longer pending with its operation (#262). Only a deleted model's uploads
   * go back to the staging area. While the model exists, every upload reserved for it is its current tree, an older
   * tree (MOD-020) or a newer replacement's, and this attempt's own reservations were already switched in or handed
   * back by the attempt that cleared `pending`: releasing them would let the cleanup delete the files of a live model.
   */
  private async releaseIfDeleted(db: Db, modelId: string): Promise<void> {
    if ((await this.models(db).countDocuments({ _id: new ObjectId(modelId) }, { limit: 1 })) > 0) return;
    await this.uploads(db).updateMany({ modelId }, { $set: { modelId: null } });
  }

  /**
   * Compensation of a failed processing (OPS-004): a new model disappears, a replacement keeps the old files. Called by
   * the attempt that refuses its input (with its lease fence) and as the kind's onFailed (#522: without one, late or
   * twice). The model is read inside the transaction and touched only while it still waits for this operation: nothing
   * happens to a model already switched, compensated or given a newer replacement. A replacement that leaves old files
   * in use records its reason in the same write (MOD-037), so an older failure never overwrites a newer success.
   */
  private async failProcessing(failed: {
    readonly operationId: string;
    readonly payload: ProcessingPayload;
    readonly client: MongoClient;
    readonly db: Db;
    /** Why the operation fails. */
    readonly error: Problem;
    fence?(session: ClientSession): Promise<void>;
    /** The operation's final state, written with the compensation (an attempt's own, not onFailed). */
    record?(session: ClientSession): Promise<void>;
  }) {
    const { operationId } = failed;
    const { modelId, mode } = failed.payload;
    const models = this.models(failed.db);
    const uploads = this.uploads(failed.db);
    await withTransaction(failed.client, async (session) => {
      await failed.fence?.(session);
      await failed.record?.(session);
      const model = await models.findOne({ _id: new ObjectId(modelId) }, { session });
      if (model === null || model.pending?.operationId !== operationId) return;
      // The current tree and the older trees (MOD-020) stay the model's; only the replacement's uploads go back.
      const keep = keptIds(model).map((i) => new ObjectId(i));
      await uploads.updateMany({ modelId, _id: { $nin: keep } }, { $set: { modelId: null } }, { session });
      // The model keeps its old picture; the one of the refused files is unused again.
      if (model.pending.picture !== undefined) await releasePicture(failed.db, session, model.pending.picture.id);
      if (mode === 'create') {
        // A new model disappears only while no chapter uses it (the same condition as deleteModel, W7-B): a draft
        // chapter may already name it. Otherwise it stays as a failed draft without files: `processing` with the
        // failed operation, so it cannot be published, may get new files or be deleted once unused (DEVCR MINOR-3).
        const gone = await models.findOneAndDelete(
          { _id: model._id, 'pending.operationId': operationId, ...NOT_IN_USE },
          { session },
        );
        if (gone !== null)
          await new DomainEventPublisher(failed.db).publish(session, {
            type: 'ModelDeleted',
            version: 1,
            aggregate: { type: 'model', id: modelId },
            data: { modelId, name: gone.name, version: gone.version + 1 },
          });
        else
          await models.updateOne(
            { _id: model._id, 'pending.operationId': operationId },
            { $set: { pending: null, processingOperationId: operationId } },
            { session },
          );
      } else
        // A replacement leaves the previous files. A failed draft has none: it stays failed (`processing` with the
        // failed operation) and never becomes `ready` without files (DEVCR R2-MINOR-1).
        await models.updateOne(
          { _id: model._id, 'pending.operationId': operationId },
          {
            $set:
              model.files === null
                ? { pending: null, processingOperationId: operationId }
                : {
                    pending: null,
                    processingState: 'ready',
                    processingOperationId: null,
                    failedReplacement: { operationId, initiatorId: model.pending.initiatorId, error: failed.error },
                  },
          },
          { session },
        );
    });
  }
}

/**
 * The picture of a model once its new files take over (MOD-041): the one saved with them; else none when the model file
 * or the main texture is another one, so a model never shows a picture of other files. The chosen view goes only with
 * the model file.
 */
function switchedPicture(
  model: ModelDocument,
  modelFileId: string,
  mainTextureFileId: string | undefined,
): { picture: ModelPicture | null; pictureView: PictureView | null } {
  const saved = model.pending?.picture;
  if (saved !== undefined) return { picture: { id: saved.id, sha256: saved.sha256 }, pictureView: saved.view };
  const sameModel = modelFileId === model.files?.id;
  const sameLook = sameModel && mainTextureFileId === model.mainTexture?.textureFileId;
  return {
    picture: sameLook ? (model.picture ?? null) : null,
    pictureView: sameModel ? (model.pictureView ?? null) : null,
  };
}

/** Files a model keeps through a failed or abandoned replacement: its current tree and its older trees (MOD-020). */
const keptIds = (model: ModelDocument): string[] => [...model.fileIds, ...previousFileIds(model)];
