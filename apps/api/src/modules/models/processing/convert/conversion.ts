import { Readable } from 'node:stream';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ObjectId, type Db } from 'mongodb';
import { FLAGS } from '@mish/flags';
import type { ServerFlags } from '@mish/flags/server';
import { KIT_LOGGER, type Logger } from '@mish/service-kit';
import type { ModelFileNode } from '@mish/model-files';
import { FEATURE_FLAGS } from '../../../flags';
import type { OperationContext } from '../../../operations';
import { deleteFiles, openDownload, storeStream } from '../../file-store';
import { MODELS_COLLECTION, UPLOADS_COLLECTION, type ConversionWarning, type UploadDocument } from '../../model';
import { MODELS_OPTIONS, type ModelsOptions } from '../../options';
import { ConversionRunner } from './runner';
import type { SourceKind } from './session';

/** What the CONVERT step leaves for the fenced switch of model-processing. */
export interface ConversionOutcome {
  /** The converted GLB (a stored file with a `derived` upload reserved for the model), or null: the viewer loads the original. */
  readonly viewerFileId: string | null;
  /** Why there is no converted file although one was attempted; null = converted, skipped or not needed. */
  readonly warning: ConversionWarning | null;
}

const NONE: ConversionOutcome = { viewerFileId: null, warning: null };
/** A converted GLB is far smaller than its source; the bound only stops a runaway result. */
const MAX_OUTPUT_BYTES = 1024 * 1024 * 1024;

/**
 * The CONVERT step of model-processing (ADR 0005 R28/R29, #140): the model file (root of the tree) as OBJ → GLB with
 * Meshopt, or a GLB re-coded with Meshopt; textures stay as uploaded. The CPU work runs in a worker thread
 * (ConversionRunner: concurrency 1, heap limit, memory budget, timeout, the operation's abort signal); this class only
 * streams the source out of GridFS and the result back in.
 *
 * A conversion that fails is not a failed upload: the model keeps its original (which the viewer loads), and the step
 * returns a warning for the operation result and the model (`MODEL_CONVERSION_FAILED` with `reason`). Only an abort
 * (shutdown, lost lease) throws, so the queue retries the whole processing. The flag `models.conversion` (D4) off =
 * no conversion at all.
 *
 * The result is stored like an upload (a GridFS file plus an upload document in state `derived`, reserved for the
 * model, never reservable by a request), so every existing rule applies to it unchanged: model-processing adds its id
 * to the model's `fileIds` in the same fenced switch as the tree (FILE-019 downloads, D7 drafts), a replacement
 * releases it with the old tree, deleteModel deletes it with the model's files, and the orphan cleanup removes it if a
 * crash leaves it behind (AS-06; expiresAt is in the past from the start, so it goes as soon as no model holds it).
 */
@Injectable()
export class ModelConversion {
  readonly runner: ConversionRunner;

  constructor(
    @Inject(MODELS_OPTIONS) options: ModelsOptions,
    // The app always provides it (FlagsModule.forRoot in app.module.ts); module tests that leave FlagsModule out get
    // the flag's typed default, the same value as an app started without FEATURE_FLAGS.
    @Optional() @Inject(FEATURE_FLAGS) private readonly flags: Pick<ServerFlags, 'isEnabled'> | null,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {
    this.runner = new ConversionRunner({
      timeoutMs: options.MODEL_CONVERSION_TIMEOUT_MS,
      maxHeapMb: options.MODEL_CONVERSION_MAX_HEAP_MB,
      maxMemoryMb: options.MODEL_CONVERSION_MAX_MEMORY_MB,
      glbRecodeMaxMb: options.MODEL_CONVERSION_GLB_RECODE_MAX_MB,
    });
  }

  async convert(
    ctx: OperationContext<unknown>,
    model: { readonly id: string; readonly ownerId: string },
    root: ModelFileNode,
    rootUpload: UploadDocument | undefined,
  ): Promise<ConversionOutcome> {
    const enabled = this.flags ? await this.flags.isEnabled('models.conversion') : FLAGS['models.conversion'].default;
    if (!enabled) return NONE;
    const kind: SourceKind | null =
      rootUpload?.fileType === 'obj' ? 'obj' : rootUpload?.fileType === 'glb' ? 'glb' : null;
    if (kind === null || rootUpload === undefined) return NONE;

    const uploads = ctx.db.collection<UploadDocument>(UPLOADS_COLLECTION);
    // An earlier attempt of this processing may have stored a result before it was interrupted: not part of any tree.
    await this.removeStale(ctx.db, model.id);

    const fileName = root.name ?? rootUpload.fileName;
    const started = Date.now();
    const source = openDownload(ctx.db, rootUpload._id);
    const result = await this.runner
      .run(source, { kind, name: baseName(fileName), signal: ctx.signal })
      // A run that timed out (or waited too long) may not have read the stream to its end.
      .finally(() => source.destroy());
    const log = {
      'event.dataset': 'mish.models.conversion',
      'event.duration': (Date.now() - started) * 1_000_000,
      'mish.model.id': model.id,
      'mish.operation.id': ctx.operationId,
      'file.extension': kind,
    };
    if (result.kind === 'failed') {
      this.logger.warn(
        { ...log, 'event.outcome': 'failure', 'error.code': result.reason, 'error.message': result.detail },
        'model conversion failed, the model keeps its original',
      );
      return {
        viewerFileId: null,
        warning: { code: 'MODEL_CONVERSION_FAILED', params: { reason: result.reason, fileName } },
      };
    }
    this.logger.info(
      {
        ...log,
        'event.outcome': 'success',
        'mish.conversion.result': result.kind,
        ...(result.kind === 'unchanged' && result.reason !== undefined
          ? { 'mish.conversion.unchanged_reason': result.reason }
          : {}),
        'mish.conversion.input_bytes': result.stats.inputBytes,
        'mish.conversion.output_bytes': result.stats.outputBytes,
      },
      'model conversion finished',
    );
    if (result.kind === 'unchanged') return NONE;

    const glbName = `${baseName(fileName)}.glb`;
    // File first, then its upload document: a crash in between leaves a file without a document (cleanup step 3).
    const stored = await storeStream(
      ctx.db,
      Readable.from([Buffer.from(result.glb.buffer, result.glb.byteOffset, result.glb.byteLength)]),
      { ownerId: model.ownerId, fileName: glbName },
      MAX_OUTPUT_BYTES,
    );
    const now = new Date();
    await uploads.insertOne({
      _id: stored.id,
      ownerId: model.ownerId,
      // ':' is outside the client Idempotency-Key pattern (^[A-Za-z0-9_-]{8,128}$): no upload request can take it.
      key: `derived:${ctx.operationId}:${ctx.attempt}`,
      fileName: glbName,
      size: stored.size,
      sha256: stored.sha256,
      fileType: 'glb',
      state: 'derived',
      operationId: ctx.operationId,
      created: now,
      expiresAt: new Date(0),
      modelId: model.id,
    });
    return { viewerFileId: stored.id.toHexString(), warning: null };
  }

  /**
   * Results of interrupted attempts: derived uploads of the model that its current tree does not name. A stale attempt
   * that stores its GLB after this ran is refused by the fenced switch; its file (never in `fileIds`, so never
   * downloadable) stays until the model's next processing or deleteModel removes it (DEVCR-M2-12 NIT-3).
   */
  private async removeStale(db: Db, modelId: string): Promise<void> {
    const uploads = db.collection<UploadDocument>(UPLOADS_COLLECTION);
    const model = await db
      .collection<{ fileIds: string[] }>(MODELS_COLLECTION)
      .findOne({ _id: new ObjectId(modelId) }, { projection: { fileIds: 1 } });
    const keep = (model?.fileIds ?? []).map((id) => new ObjectId(id));
    const stale = await uploads
      .find({ modelId, state: 'derived', _id: { $nin: keep } }, { projection: { _id: 1 } })
      .toArray();
    if (stale.length === 0) return;
    const ids = stale.map((u) => u._id.toHexString());
    const failed = await deleteFiles(db, ids);
    await uploads.deleteMany({
      _id: { $in: stale.map((u) => u._id), $nin: failed.map((f) => new ObjectId(f)) },
      state: 'derived',
    });
  }
}

const baseName = (fileName: string): string => fileName.replace(/\.[^.]*$/, '') || 'model';
