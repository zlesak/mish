import { Inject, Injectable, Optional, type OnApplicationBootstrap, type OnModuleInit } from '@nestjs/common';
import { ObjectId, type ClientSession, type Db, type GridFSFile, type MongoClient } from 'mongodb';
import {
  CleanupRegistry,
  JobQueue,
  KIT_CONFIG,
  KIT_LOGGER,
  QueueWorker,
  type AppConfig,
  type CleanupTask,
  type JobContext,
  type Logger,
} from '@mish/service-kit';
import { deleteFile } from './file-store';
import {
  FILES_BUCKET,
  MODELS_COLLECTION,
  UPLOADS_COLLECTION,
  type ModelDocument,
  type PreviousTree,
  type UploadDocument,
} from './model';
import { ModelsService } from './models.service';
import { MODELS_OPTIONS, type ModelsOptions } from './options';
import { pictureCleanupTask } from './pictures/cleanup';
import { AttemptSnapshotFiles } from './ports';

export const ORPHAN_CLEANUP = 'models.orphan-files';
/** A GridFS file younger than this may still be in the middle of an upload request. */
const IN_FLIGHT_MS = 6 * 3600_000;

/**
 * AS-06, MOD-008: every multi-step write of the module orders its steps so that a crash leaves at most files nobody
 * refers to; this task removes them. Safe to repeat (FILE-008: a missing file is skipped).
 *  1. uploads no model uses, past their expiresAt (released old trees have expiresAt 0);
 *  2. uploads reserved for a model that no longer exists and whose processing is over;
 *  3. GridFS files without an upload document (a crash between storing the stream and recording it), when old enough
 *     not to be an upload in progress.
 */
export function orphanCleanupTask(now: () => Date = () => new Date()): CleanupTask {
  return {
    name: ORPHAN_CLEANUP,
    async run({ db, signal }) {
      let removed = 0;
      const uploads = db.collection<UploadDocument>(UPLOADS_COLLECTION);
      const remove = async (id: ObjectId) => {
        await deleteFile(db, id);
        await uploads.deleteOne({ _id: id });
        removed++;
      };
      for await (const u of uploads.find({ modelId: null, expiresAt: { $lt: now() } })) {
        if (signal.aborted) return removed;
        // Conditional: a model may have reserved it between the find and now.
        const gone = await uploads.findOneAndDelete({ _id: u._id, modelId: null });
        if (gone !== null) {
          await deleteFile(db, u._id);
          removed++;
        }
      }
      const reservedFor = await uploads.distinct('modelId', { modelId: { $ne: null } });
      const oids = reservedFor.filter((m): m is string => /^[0-9a-f]{24}$/i.test(m ?? '')).map((m) => new ObjectId(m));
      const alive = new Set(
        (
          await db
            .collection<ModelDocument>(MODELS_COLLECTION)
            .find({ _id: { $in: oids } }, { projection: { _id: 1 } })
            .toArray()
        ).map((m) => m._id.toHexString()),
      );
      for (const modelId of reservedFor) {
        if (signal.aborted) return removed;
        if (modelId === null || alive.has(modelId)) continue;
        for await (const u of uploads.find({ modelId })) await remove(u._id);
      }
      const files = db.collection<GridFSFile>(`${FILES_BUCKET}.files`);
      const cutoff = new Date(now().getTime() - IN_FLIGHT_MS);
      for await (const f of files.find({ uploadDate: { $lt: cutoff } }, { projection: { _id: 1 } })) {
        if (signal.aborted) return removed;
        if ((await uploads.countDocuments({ _id: f._id as ObjectId }, { limit: 1 })) === 0) {
          await deleteFile(db, f._id as ObjectId);
          removed++;
        }
      }
      // 4. Chunks without a file document: a stream cut before GridFS wrote its `.files` entry (a crash or an abort
      //    that slipped past the stream's own cleanup, DEVCR MAJOR-1). The file id is the ObjectId made when the
      //    upload started, so its time says how old the upload is; younger than IN_FLIGHT may still be streaming
      //    (uploads are cut after MODEL_UPLOAD_MAX_DURATION_S, well below it).
      const chunkIds = await db
        .collection<{ files_id: ObjectId }>(`${FILES_BUCKET}.chunks`)
        .distinct('files_id', { files_id: { $lt: ObjectId.createFromTime(Math.floor(cutoff.getTime() / 1000)) } });
      for (const fileId of chunkIds) {
        if (signal.aborted) return removed;
        if ((await files.countDocuments({ _id: fileId }, { limit: 1 })) > 0) continue;
        if ((await uploads.countDocuments({ _id: fileId }, { limit: 1 })) > 0) continue;
        await db.collection(`${FILES_BUCKET}.chunks`).deleteMany({ files_id: fileId });
        removed++;
      }
      return removed;
    },
  };
}

@Injectable()
export class ModelsCleanup implements OnModuleInit {
  constructor(private readonly registry: CleanupRegistry) {}
  onModuleInit(): void {
    this.registry.register(orphanCleanupTask());
    this.registry.register(pictureCleanupTask());
  }
}

// ------------------------------------------------------------------------- older trees (MOD-027, MOD-028, R89, #232)

export const PREVIOUS_TREES_JOB = 'models.previous-trees';
/** Daily (R89): older trees are rare (R64) and nothing waits for their release. */
export const PREVIOUS_TREES_EVERY_MS = 24 * 3600_000;
/**
 * An older tree retired less than this ago is never released (S6). An attempt start reads the model and inserts its
 * snapshot in a separate step; a start that read the tree while it was still current may insert after a transaction
 * that re-checked the references (snapshot isolation does not see an insert it does not conflict with). A day is far
 * longer than any request, so by then every such start has committed and the re-check in the transaction sees it.
 */
export const PREVIOUS_TREE_GRACE_MS = 24 * 3600_000;
/** MOD-028: more older trees than this on one model is worth a look (R89: no hard cap). */
export const PREVIOUS_TREES_WARN_COUNT = 20;
/** MOD-028: the older trees of all models taking more than this share of MODELS_STORAGE_BUDGET_GB (R89, R64 trigger). */
export const PREVIOUS_TREES_WARN_SHARE = 0.1;

/** What the daily job needs of the queue's JobContext: the worker's pool, its signal and the lease fence (W7). */
export type PreviousTreesJob = Pick<JobContext, 'db' | 'client' | 'signal' | 'fence'>;

export interface PreviousTreesDeps {
  /** The `assessment` port; without it nothing is released (fail closed, ports.ts). */
  readonly snapshots: AttemptSnapshotFiles | undefined;
  /** ModelsService.deleteReleased: deletes uploads still `released`, then their files (FILE-006/007). */
  readonly deleteReleased: (db: Db, ids: readonly string[]) => Promise<void>;
  readonly logger: Logger;
  readonly budgetBytes: number;
  readonly now?: () => Date;
}

/** Counts of one run (the log line carries exactly these, no names). */
export interface PreviousTreesRun {
  readonly models: number;
  readonly releasedTrees: number;
  readonly releasedFiles: number;
  readonly keptTrees: number;
  readonly warnings: number;
}

/**
 * Files only `tree` holds: not the current tree's (MOD-022, MOD-023 keep files across replacements) and not another
 * kept tree's. Releasing the tree may delete exactly these, so the snapshot references are asked about these.
 */
const ownFiles = (doc: ModelDocument, index: number): string[] => {
  const others = new Set([
    ...doc.fileIds,
    ...(doc.previousTrees ?? []).flatMap((t, i) => (i === index ? [] : t.fileIds)),
  ]);
  return [...new Set(doc.previousTrees![index]!.fileIds)].filter((f) => !others.has(f));
};

const sameTree = (a: PreviousTree, b: PreviousTree) =>
  a.version === b.version &&
  a.retainedAt.getTime() === b.retainedAt.getTime() &&
  a.fileIds.length === b.fileIds.length &&
  a.fileIds.every((f, i) => f === b.fileIds[i]);

/**
 * MOD-027 (R89, S6): releases the older trees of every model that no attempt or result names any more. Per tree:
 *  1. a scan outside any transaction picks a candidate (retired longer ago than the grace, nothing names its own files);
 *  2. ONE fenced transaction (W7: a cleanup that lost its lease commits nothing) reads the model again, asks the port
 *     again inside the transaction, and only then drops the tree from `previousTrees` and turns its own files
 *     `retained → released`. The write on the model document conflicts with a concurrent replacement or delete;
 *  3. after the commit the released files are deleted (a crash leaves released uploads for the orphan cleanup, AS-06).
 * MOD-028: a model left with more than 20 trees gets a warning, and so does the run when the older trees of all models
 * together take more than 10 % of the storage budget; nothing more.
 */
export function previousTreesCleanup(deps: PreviousTreesDeps): (job: PreviousTreesJob) => Promise<PreviousTreesRun> {
  const now = deps.now ?? (() => new Date());
  return async (job) => {
    const run = { models: 0, releasedTrees: 0, releasedFiles: 0, keptTrees: 0, warnings: 0 };
    let olderBytes = 0;
    const snapshots = deps.snapshots;
    const models = job.db.collection<ModelDocument>(MODELS_COLLECTION);
    const uploads = job.db.collection<UploadDocument>(UPLOADS_COLLECTION);
    const ids = await models
      .find({ 'previousTrees.0': { $exists: true } }, { projection: { _id: 1 } })
      .map((m) => m._id)
      .toArray();
    for (const oid of ids) {
      if (job.signal.aborted) break;
      run.models++;
      const modelId = oid.toHexString();
      const cutoff = now().getTime() - PREVIOUS_TREE_GRACE_MS;
      const releasable = async (doc: ModelDocument, index: number, session?: ClientSession) => {
        const tx = session === undefined ? undefined : { db: job.db, session };
        if (snapshots === undefined) return null;
        if (doc.previousTrees![index]!.retainedAt.getTime() > cutoff) return null;
        const own = ownFiles(doc, index);
        return (await snapshots.anySnapshotFile(modelId, own, tx)) ? null : own;
      };
      // One tree at a time, each against a fresh read: releasing one changes what the others hold alone.
      for (let skip = 0; ;) {
        if (job.signal.aborted) break;
        const doc = await models.findOne({ _id: oid });
        const trees = doc?.previousTrees ?? [];
        if (doc === null || skip >= trees.length) break;
        const candidate = trees[skip]!;
        if ((await releasable(doc, skip)) === null) {
          skip++;
          continue;
        }
        const released = await inTransaction(job.client, async (session) => {
          await job.fence(session);
          const current = await models.findOne({ _id: oid }, { session });
          const index = (current?.previousTrees ?? []).findIndex((t) => sameTree(t, candidate));
          if (current === null || index < 0) return null;
          const own = await releasable(current, index, session);
          if (own === null) return null;
          await models.updateOne(
            { _id: oid },
            { $set: { previousTrees: current.previousTrees!.filter((_, i) => i !== index) } },
            { session },
          );
          // Only uploads still `retained` for this model are released (and counted): nothing else is deleted below.
          const changed =
            own.length === 0
              ? 0
              : (
                  await uploads.updateMany(
                    { _id: { $in: own.map((f) => new ObjectId(f)) }, modelId, state: 'retained' },
                    { $set: { modelId: null, state: 'released', expiresAt: new Date(0) } },
                    { session },
                  )
                ).modifiedCount;
          return { own, changed };
        });
        if (released === null) {
          skip++;
          continue;
        }
        run.releasedTrees++;
        run.releasedFiles += released.changed;
        // eslint-disable-next-line mish/no-dropped-rejection -- what stays released has expired; a later cleanup removes it
        await deps.deleteReleased(job.db, released.own).catch(() => undefined);
      }
      const left = await models.findOne({ _id: oid }, { projection: { fileIds: 1, previousTrees: 1 } });
      if (left === null) continue;
      const trees = left.previousTrees ?? [];
      run.keptTrees += trees.length;
      olderBytes += await olderTreeBytes(job.db, left);
      if (trees.length > PREVIOUS_TREES_WARN_COUNT) {
        warn(deps, 'TREE_COUNT', { 'mish.model.id': modelId, 'mish.models.previous_trees': trees.length });
        run.warnings++;
      }
    }
    // MOD-028 (R89, R64 trigger): the older trees of ALL models together against the storage budget.
    if (olderBytes > deps.budgetBytes * PREVIOUS_TREES_WARN_SHARE) {
      warn(deps, 'STORAGE_SHARE', {
        'mish.models.previous_tree_bytes': olderBytes,
        'mish.models.budget_bytes': deps.budgetBytes,
      });
      run.warnings++;
    }
    deps.logger.info(
      {
        'event.dataset': 'mish.models',
        'event.action': PREVIOUS_TREES_LOG_ACTION,
        'mish.models.models': run.models,
        'mish.models.released_trees': run.releasedTrees,
        'mish.models.released_files': run.releasedFiles,
        'mish.models.kept_trees': run.keptTrees,
        'mish.models.previous_tree_bytes': olderBytes,
        'mish.models.warnings': run.warnings,
      },
      'older model trees cleaned up',
    );
    return run;
  };
}

const PREVIOUS_TREES_LOG_ACTION = 'models-previous-trees';
/** MOD-028: the event name of the rule text (docs/domain-rules.md). */
export const PREVIOUS_TREES_WARNING = 'models.previous_trees';

/** MOD-028: one warning line, ids and counts only; it changes nothing. */
function warn(deps: PreviousTreesDeps, reason: 'TREE_COUNT' | 'STORAGE_SHARE', fields: Record<string, unknown>) {
  deps.logger.warn(
    {
      'event.dataset': 'mish.models',
      'event.action': PREVIOUS_TREES_WARNING,
      'event.reason': reason,
      ...fields,
    },
    reason === 'TREE_COUNT' ? 'model keeps many older trees' : 'older model trees take much storage',
  );
}

/** Bytes of the files only older trees of the model hold (the current tree's files would be stored anyway). */
async function olderTreeBytes(db: Db, doc: Pick<ModelDocument, 'fileIds' | 'previousTrees'>): Promise<number> {
  const current = new Set(doc.fileIds);
  const files = [...new Set((doc.previousTrees ?? []).flatMap((t) => t.fileIds))]
    .filter((f) => !current.has(f) && /^[0-9a-f]{24}$/i.test(f))
    .map((f) => new ObjectId(f));
  if (files.length === 0) return 0;
  const [sum] = await db
    .collection<GridFSFile>(`${FILES_BUCKET}.files`)
    .aggregate<{ bytes: number }>([
      { $match: { _id: { $in: files } } },
      { $group: { _id: null, bytes: { $sum: '$length' } } },
    ])
    .toArray();
  return sum?.bytes ?? 0;
}

async function inTransaction<T>(client: MongoClient, work: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = client.startSession();
  try {
    return await session.withTransaction(() => work(session));
  } finally {
    await session.endSession();
  }
}

/** Registers the daily older-trees cleanup on the worker (separate pool, AS-02) and schedules it at start and daily. */
@Injectable()
export class PreviousTreesCleanup implements OnModuleInit, OnApplicationBootstrap {
  readonly run: (job: PreviousTreesJob) => Promise<PreviousTreesRun>;

  constructor(
    @Inject(KIT_CONFIG) private readonly config: AppConfig,
    @Inject(KIT_LOGGER) logger: Logger,
    @Inject(MODELS_OPTIONS) options: ModelsOptions,
    private readonly queue: JobQueue,
    private readonly worker: QueueWorker,
    service: ModelsService,
    @Optional() @Inject(AttemptSnapshotFiles) snapshots?: AttemptSnapshotFiles,
  ) {
    this.run = previousTreesCleanup({
      snapshots,
      deleteReleased: (db, ids) => service.deleteReleased(db, ids),
      logger,
      budgetBytes: options.MODELS_STORAGE_BUDGET_GB * 1e9,
    });
  }

  onModuleInit(): void {
    this.worker.register(
      PREVIOUS_TREES_JOB,
      async (job) => {
        await this.run(job);
      },
      { concurrency: 1, maxAttempts: 3, timeoutMs: 15 * 60_000, backoffBaseMs: 60_000 },
    );
  }

  onApplicationBootstrap(): void {
    if (this.config.WORKERS_ENABLED) this.worker.every(this.queue, PREVIOUS_TREES_JOB, PREVIOUS_TREES_EVERY_MS);
  }
}
