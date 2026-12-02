import type { Readable } from 'node:stream';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import busboy from 'busboy';
import type { Request } from 'express';
import { MongoNetworkError, MongoServerSelectionError, ObjectId, type Collection, type MongoClient } from 'mongodb';
import {
  AuditLog,
  err,
  IDEMPOTENCY_KEY,
  isDuplicateKey,
  KIT_AUDIT,
  KIT_LOGGER,
  KIT_MONGO,
  ok,
  virusScanStep,
  type AppError,
  type Logger,
  type Result,
  type VirusScanner,
} from '@mish/service-kit';
import {
  OperationFailedError,
  OperationsService,
  toView,
  type OperationContext,
  type OperationView,
} from '../../operations';
import { ModelsPublicApi } from '../../models';
import { chapterLocation, idSchema } from '../chapter';
import { ChaptersService } from '../chapters.service';
import { prepareImage, storeImage } from '../images/image-store';
import {
  ArchiveTooLargeError,
  deleteArchive,
  gridFsSource,
  IMPORTS_COLLECTION,
  openArchive,
  storeArchive,
  type ImportDocument,
} from './import-store';
import { importMoodleArchive, type ImportSummary } from './importer';
import { ArchiveRejectedError } from './limits';
import { IMPORT_OPTIONS, IMPORT_VIRUS_SCANNER, type ImportOptions } from './options';

interface ImportPayload {
  readonly importId: string;
}

/** common.yaml MoodleImportSummary. */
export interface MoodleImportSummary extends ImportSummary {
  readonly chapterId: string;
}

export type ImportOutcome = { readonly operation: OperationView; readonly replay: boolean };

const MB = 1024 * 1024;
const KIND = 'chapter-import-moodle';
const invalid = (pointer: string, code: string): Result<never, AppError> =>
  err({ code: 'REQUEST_INVALID', errors: [{ pointer, code }] });

// eslint-disable-next-line no-control-regex -- control characters are what it removes
const CONTROL = /[\u0000-\u001f\u007f]/g;
/**
 * What a failed conversion (after VIRUS_SCAN) ends as (F6, MINOR-1): a refused archive and the conversion deadline are
 * ARCHIVE_REJECTED, anything else is a final INTERNAL_ERROR, because a conversion is deterministic in the archive and a
 * retry would only repeat it. `null` = the operation itself was aborted (cancel, job timeout, shutdown): rethrown, so
 * the queue keeps its own semantics. Transient storage errors (Mongo network, RetryableReadError) are retried by the queue.
 */
export function conversionFailure(
  e: unknown,
  state: { readonly cancelled: boolean; readonly deadline: boolean },
): AppError | null {
  if (state.cancelled) return null;
  // A transient storage error (the network to Mongo): not the archive's fault, the queue retries (bounded attempts).
  if (isTransientStorageError(e)) return null;
  if (e instanceof ArchiveRejectedError) return { code: 'ARCHIVE_REJECTED', params: { reason: e.reason } };
  if (state.deadline) return { code: 'ARCHIVE_REJECTED', params: { reason: 'tooComplex' } };
  return { code: 'INTERNAL_ERROR' };
}

// A server-selection timeout (a primary election, a replica briefly unreachable) is as transient as a dropped
// connection (DEVCR-M3-3 NIT-4).
const isTransientStorageError = (e: unknown): boolean =>
  e instanceof MongoNetworkError ||
  e instanceof MongoServerSelectionError ||
  (e instanceof Error &&
    (e as { hasErrorLabel?: (label: string) => boolean }).hasErrorLabel?.('RetryableReadError') === true);

/** File name as the browser sent it, without a path, bounded (summary, audit). */
const safeName = (name: string | undefined): string =>
  (name ?? '')
    .replace(/^.*[\\/]/, '')
    .replace(CONTROL, '')
    .slice(0, 255) || 'moodle.zip';

/**
 * importChapterFromMoodle (chapter.yaml, #25, #115, CH-024…028). The request streams the archive into GridFS (never
 * whole in memory, 150 MiB) after the `mainModelId` field, checks the model (CH-005) and starts the operation
 * `chapter-import-moodle`. The job scans the archive (VIRUS_SCAN, D3, fail closed), converts it with the bounded
 * importer and creates the chapter as a draft in one fenced transaction, then deletes the archive.
 *
 * Idempotency (OPS-006) as for model uploads: unique (owner, Idempotency-Key); a repeat with the same archive (name,
 * size, SHA-256) and model returns the first operation, anything else is 422 IDEMPOTENCY_KEY_MISMATCH.
 */
@Injectable()
export class MoodleImportService implements OnModuleInit {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    @Inject(IMPORT_OPTIONS) private readonly options: ImportOptions,
    @Inject(IMPORT_VIRUS_SCANNER) private readonly scanner: VirusScanner,
    private readonly operations: OperationsService,
    private readonly chapters: ChaptersService,
    private readonly models: ModelsPublicApi,
  ) {}

  private imports(): Collection<ImportDocument> {
    return this.mongo.db().collection<ImportDocument>(IMPORTS_COLLECTION);
  }

  /** clamd down = retry with backoff (AS-07); the archive waits meanwhile. */
  readonly attempts = 10;

  onModuleInit(): void {
    this.operations.registerKind<ImportPayload>(KIND, {
      cancellable: false,
      // One import at a time per process: the memory bound of the import (limits.ts) holds per process, not per job.
      concurrency: 1,
      maxAttempts: this.attempts,
      backoffBaseMs: 5_000,
      timeoutMs: this.options.CLAMD_TIMEOUT_MS + this.options.MOODLE_IMPORT_TIMEOUT_MS,
      run: (ctx) => this.run(ctx),
    });
  }

  async receive(request: Request, ownerId: string, key: string | undefined): Promise<Result<ImportOutcome, AppError>> {
    if (key === undefined || !IDEMPOTENCY_KEY.test(key))
      return err({
        code: 'REQUEST_INVALID',
        errors: [{ parameter: 'Idempotency-Key', code: key === undefined ? 'REQUIRED' : 'PATTERN' }],
      });
    if (!/^multipart\/form-data/i.test(request.headers['content-type'] ?? '')) return invalid('', 'MULTIPART_REQUIRED');

    const max = this.options.MOODLE_IMPORT_MAX_BYTES;
    type Stored = { id: ObjectId; size: number; sha256: string; fileName: string; mainModelId: string };
    const stored = await new Promise<Result<Stored, AppError>>((resolve) => {
      let bb: busboy.Busboy;
      try {
        bb = busboy({
          headers: request.headers,
          limits: { files: 1, fields: 1, parts: 2, fieldSize: 128, fieldNameSize: 32, fileSize: max + 1 },
        });
      } catch {
        return resolve(invalid('', 'MULTIPART_INVALID'));
      }
      let handled = false;
      let fileSeen = false;
      let mainModelId: string | undefined;
      let current: Readable | undefined;
      const settle = (r: Result<Stored, AppError>) => {
        clearTimeout(deadline);
        if (handled) return;
        handled = true;
        resolve(r);
      };
      const abort = (code: string) => {
        current?.destroy(new Error(`upload aborted: ${code}`));
        settle(invalid('/file', code));
      };
      const deadline = setTimeout(
        () => {
          abort('UPLOAD_TOO_SLOW');
          request.destroy();
        },
        Math.min(this.options.MOODLE_IMPORT_MAX_DURATION_S * 1000, 2 ** 31 - 1),
      );
      deadline.unref();
      bb.on('field', (name, value, info) => {
        if (name !== 'mainModelId' || info.valueTruncated || handled) return;
        mainModelId = value;
      });
      bb.on('file', (field, stream, info) => {
        if (field !== 'file' || handled) {
          stream.resume();
          return settle(invalid('/file', 'REQUIRED'));
        }
        // The model comes first (the archive is streamed, nothing is kept to wait for a later field).
        if (mainModelId === undefined) {
          stream.resume();
          return settle(invalid('/mainModelId', 'MAIN_MODEL_BEFORE_FILE'));
        }
        if (!idSchema.safeParse(mainModelId).success) {
          stream.resume();
          return settle(invalid('/mainModelId', 'PATTERN'));
        }
        fileSeen = true;
        current = stream;
        const fileName = safeName(info.filename);
        const model = mainModelId;
        storeArchive(this.mongo.db(), stream, { ownerId, fileName }, max).then(
          (r) => settle(ok({ ...r, fileName, mainModelId: model })),
          (e: unknown) =>
            settle(
              e instanceof ArchiveTooLargeError
                ? err({ code: 'FILE_TOO_LARGE', params: { fileName, maxMegabytes: Math.floor(max / MB) } })
                : invalid('/file', 'UPLOAD_INTERRUPTED'),
            ),
        );
      });
      bb.on('filesLimit', () => undefined);
      bb.on('fieldsLimit', () => undefined);
      bb.on('partsLimit', () => undefined);
      bb.on('error', () => abort('MULTIPART_INVALID'));
      bb.on('close', () => {
        if (!fileSeen) settle(invalid(mainModelId === undefined ? '/mainModelId' : '/file', 'REQUIRED'));
      });
      request.on('close', () => {
        if (!request.complete) abort('UPLOAD_INTERRUPTED');
      });
      request.pipe(bb);
    });
    if (!stored.ok) {
      request.unpipe();
      return stored;
    }
    const file = stored.value;
    const db = this.mongo.db();
    if (file.size === 0) {
      await deleteArchive(db, file.id);
      return err({ code: 'ARCHIVE_REJECTED', params: { reason: 'notMoodleExport', fileName: file.fileName } });
    }
    // CH-005, first time: the model exists (again in the job, where the chapter is written).
    if ((await this.models.getAreas(file.mainModelId)) === null) {
      await deleteArchive(db, file.id);
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/mainModelId', code: 'MODEL_NOT_FOUND' }] });
    }

    const session = this.mongo.startSession();
    try {
      const operation = await session.withTransaction(async () => {
        const chapterId = new ObjectId().toHexString();
        const view = await this.operations.start(session, {
          kind: KIND,
          initiatorId: ownerId,
          input: { importId: file.id.toHexString() } satisfies ImportPayload,
          resource: { type: 'chapter', id: chapterId },
        });
        await this.imports().insertOne(
          {
            _id: file.id,
            ownerId,
            key,
            fileName: file.fileName,
            size: file.size,
            sha256: file.sha256,
            mainModelId: file.mainModelId,
            operationId: view.id,
            chapterId,
            state: 'stored',
            created: new Date(),
          },
          { session },
        );
        return view;
      });
      return ok({ operation, replay: false });
    } catch (e) {
      await deleteArchive(db, file.id);
      if (!isDuplicateKey(e)) throw e;
      const first = await this.imports().findOne({ ownerId, key });
      if (first === null) throw e;
      if (
        first.fileName !== file.fileName ||
        first.size !== file.size ||
        first.sha256 !== file.sha256 ||
        first.mainModelId !== file.mainModelId
      )
        return err({ code: 'IDEMPOTENCY_KEY_MISMATCH' });
      const op = await this.operations.get(first.operationId);
      if (op === null) throw e;
      return ok({ operation: toView(op), replay: true });
    } finally {
      await session.endSession();
    }
  }

  /** The job. A final failure deletes the archive; a retryable one (clamd down) keeps it for the next attempt. */
  private async run(ctx: OperationContext<ImportPayload>) {
    const id = new ObjectId(ctx.payload.importId);
    try {
      const outcome = await this.convert(ctx, id);
      await this.finish(ctx, id);
      return outcome;
    } catch (e) {
      const last = ctx.attempt >= this.attempts && !ctx.signal.aborted;
      if (e instanceof OperationFailedError || last) await this.finish(ctx, id);
      throw e;
    }
  }

  private async finish(ctx: OperationContext<ImportPayload>, id: ObjectId): Promise<void> {
    await deleteArchive(ctx.db, id);
    await ctx.db.collection<ImportDocument>(IMPORTS_COLLECTION).updateOne({ _id: id }, { $set: { state: 'done' } });
  }

  private async convert(ctx: OperationContext<ImportPayload>, id: ObjectId) {
    const doc = await ctx.db.collection<ImportDocument>(IMPORTS_COLLECTION).findOne({ _id: id });
    if (doc === null) throw new OperationFailedError({ code: 'NOT_FOUND' });
    const { fileName } = doc;
    const entity = { type: 'chapter-import', id: ctx.payload.importId, name: fileName };

    // D3: the whole archive is scanned first; clamd unpacks archives itself (its own limits, AlertExceedsMax).
    await ctx.progress(5, 'VIRUS_SCAN');
    const scan = await virusScanStep(this.scanner, openArchive(ctx.db, id), ctx.signal);
    if (!scan.clean) {
      const malware = scan.verdict.verdict === 'infected';
      this.audit.record({
        action: 'virus-scan',
        outcome: 'failure',
        userId: doc.ownerId,
        entity,
        reason: malware ? 'MALWARE_DETECTED' : 'ARCHIVE_REJECTED',
        file: { sha256: doc.sha256, size: doc.size },
        ...(scan.verdict.verdict === 'infected' ? { signature: scan.verdict.signature } : {}),
      });
      this.logger.warn(
        { 'event.dataset': 'mish.chapters', 'event.action': 'import-rejected', 'mish.import.id': ctx.payload.importId },
        malware ? 'import archive infected: deleted' : 'import archive over the scan limits: deleted',
      );
      throw new OperationFailedError(
        malware
          ? { code: 'MALWARE_DETECTED', params: { fileName } }
          : { code: 'ARCHIVE_REJECTED', params: { reason: 'tooLarge', fileName } },
      );
    }

    await ctx.progress(30, 'ARCHIVE');
    // The conversion has its own deadline below the job timeout (F6): a hostile archive cannot hold the only import
    // slot for the whole job timeout, and its failure is final instead of retried 10×.
    const deadline = AbortSignal.timeout(this.options.MOODLE_IMPORT_CONVERT_MS);
    let imported;
    try {
      imported = await importMoodleArchive(gridFsSource(ctx.db, id, doc.size), {
        fileName,
        // R58 (V11-5): images become chapter image files of the owner, metadata removed (FILE-025). They come from the
        // archive scanned above (D3), so no second scan; a retried job leaves its first copies unused (FILE-027).
        storeImage: async (bytes, mime) => {
          const prepared = prepareImage(bytes, { policy: 'legacy', svg: mime === 'image/svg+xml' });
          if (!prepared.ok) return { skip: { code: prepared.problem.code } };
          const stored = await storeImage(ctx.db, prepared.image, { uploaderId: doc.ownerId, origin: 'import' });
          return { imageId: stored._id };
        },
        signal: AbortSignal.any([ctx.signal, deadline]),
      });
    } catch (e) {
      const failure = conversionFailure(e, { cancelled: ctx.signal.aborted, deadline: deadline.aborted });
      if (failure === null) throw e;
      this.audit.record({
        action: 'import',
        outcome: 'failure',
        userId: doc.ownerId,
        entity,
        reason: failure.code,
        file: { sha256: doc.sha256, size: doc.size },
      });
      this.logger.warn(
        {
          'event.dataset': 'mish.chapters',
          'event.action': 'import-rejected',
          'mish.import.id': ctx.payload.importId,
          'error.message': e instanceof Error ? e.message : String(e),
        },
        failure.code === 'INTERNAL_ERROR' ? 'import conversion crashed: final' : 'import archive refused',
      );
      throw new OperationFailedError(
        failure.code === 'ARCHIVE_REJECTED' ? { ...failure, params: { ...failure.params, fileName } } : failure,
      );
    }

    await ctx.progress(85, 'CHAPTER');
    const created = await this.chapters.createImported(
      { name: imported.name, description: null, content: imported.content, mainModelId: doc.mainModelId },
      {
        id: doc.chapterId,
        ownerId: doc.ownerId,
        worker: { client: ctx.client, db: ctx.db, fence: (s) => ctx.fence(s) },
      },
    );
    if (!created.ok) throw new OperationFailedError(created.error);
    const result: MoodleImportSummary = { chapterId: doc.chapterId, ...imported.summary };
    return {
      resource: { type: 'chapter' as const, id: doc.chapterId, location: chapterLocation(doc.chapterId) },
      result,
    };
  }
}
