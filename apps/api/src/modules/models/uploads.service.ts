import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import busboy from 'busboy';
import type { Request } from 'express';
import { ObjectId, type ClientSession, type Collection, type Db, type MongoClient } from 'mongodb';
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
  isCommitUnknown,
  isDatabaseUnavailable,
  DATABASE_RETRY_AFTER_S,
  type AppError,
  type Logger,
  type Result,
  type VirusScanner,
} from '@mish/service-kit';
import {
  decodeText,
  detectFileType,
  GLB_JSON_START,
  glbHasNothingToDraw,
  glbJsonLength,
  MAX_CSV_BYTES,
  MAX_GLB_JSON_BYTES,
  ObjInspector,
  parseGlbJson,
  refusedGlbCompression,
  safeFileName,
  SNIFF_BYTES,
  type FileFinding,
  type UploadedFileType,
} from '@mish/model-files';
import {
  OperationFailedError,
  OperationsService,
  type OperationContext,
  toView,
  type OperationView,
  SCAN_RETRY,
  scanStep,
} from '../operations';
import { onRequestLost, RequestLostError } from '../../shared/request-lost';
import { pictureIsBroken } from './content-check';
import { deleteFile, FileTooLargeError, openDownload, readAll, readHead, storeStream } from './file-store';
import { UPLOADS_COLLECTION, type UploadDocument } from './model';
import { MODELS_OPTIONS, VIRUS_SCANNER, type ModelsOptions } from './options';

interface FileCheckPayload {
  readonly uploadId: string;
}

const MB = 1024 * 1024;

/**
 * The upload deadline in milliseconds, clamped to the timer range: Node fires a timer above 2^31 − 1 ms (~24.8 days)
 * after 1 ms, which would cut every upload at once (DEVCR R2-MINOR-2). The option itself is at most 5 h.
 */
export const uploadDeadlineMs = (seconds: number): number => Math.min(seconds * 1000, 2 ** 31 - 1);

/** common.yaml `FileCheckResult`. */
export interface FileCheckResult {
  readonly uploadId: string;
  readonly fileName: string;
  readonly size: number;
  readonly fileType: UploadedFileType;
  readonly expiresAt: string;
}

export type UploadOutcome = { readonly operation: OperationView; readonly replay: boolean };

/**
 * Upload by files (ADR 0005 R30): one file per request, streamed into GridFS while its SHA-256 is computed (never whole
 * in memory, nfr 150 MB), then the `file-check` operation: size, type by content (#44), antivirus (VIRUS_SCAN, D3)
 * fail closed without quarantine (R31). A clean file waits in the staging area until a model uses it or the cleanup
 * removes it (AS-06).
 *
 * Idempotency (OPS-006, model.yaml uploadModelFile): the body is a stream, so the kit's JSON fingerprint does not
 * apply. The upload document is unique per (owner, Idempotency-Key) and remembers file name, size and SHA-256; a repeat
 * with the same content returns the original operation and the new copy is dropped, another content is
 * 422 IDEMPOTENCY_KEY_MISMATCH. Two concurrent repeats both stream, the unique index lets exactly one in.
 */
@Injectable()
export class UploadsService implements OnModuleInit {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    @Inject(MODELS_OPTIONS) private readonly options: ModelsOptions,
    @Inject(VIRUS_SCANNER) private readonly scanner: VirusScanner,
    private readonly operations: OperationsService,
  ) {}

  private uploads(db: Db = this.mongo.db()): Collection<UploadDocument> {
    return db.collection<UploadDocument>(UPLOADS_COLLECTION);
  }

  /** file-check attempts: clamd down = retry with backoff (AS-07). */
  readonly attempts = 10;

  onModuleInit(): void {
    this.operations.registerKind<FileCheckPayload>('file-check', {
      cancellable: false,
      // clamd down = retry with backoff (AS-07, R31); the file stays unused meanwhile. SCAN_RETRY keeps trying for
      // about half an hour before the operation fails INTERNAL_ERROR.
      maxAttempts: this.attempts,
      backoffBaseMs: 5_000,
      scanRetry: SCAN_RETRY,
      timeoutMs: this.options.CLAMD_TIMEOUT_MS + 60_000,
      run: (ctx) => this.inspect(ctx),
      onFailed: ({ payload, db }) => this.giveUp(db, new ObjectId(payload.uploadId)),
      onFinished: ({ payload, db }) => this.deleteRefused(db, new ObjectId(payload.uploadId)),
    });
  }

  /** Streams the one `file` part of a multipart request into the staging area and starts its file-check. */
  async receive(request: Request, ownerId: string, key: string | undefined): Promise<Result<UploadOutcome, AppError>> {
    if (key === undefined || !IDEMPOTENCY_KEY.test(key))
      return err({
        code: 'REQUEST_INVALID',
        errors: [{ parameter: 'Idempotency-Key', code: key === undefined ? 'REQUIRED' : 'PATTERN' }],
      });
    if (!/^multipart\/form-data/i.test(request.headers['content-type'] ?? ''))
      return err({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MULTIPART_REQUIRED' }] });

    const max = this.options.MODEL_UPLOAD_MAX_BYTES;
    // The part can be stored before the whole body is read: the connection may still close until the record is written.
    let lost = false;
    const stored = await new Promise<
      Result<{ id: ObjectId; size: number; sha256: string; fileName: string }, AppError>
    >((resolve) => {
      let bb: busboy.Busboy;
      try {
        bb = busboy({
          headers: request.headers,
          // Browsers send the file name in UTF-8; busboy reads it as Latin-1 unless told.
          defParamCharset: 'utf8',
          limits: { files: 1, fields: 0, parts: 1, fileSize: max + 1 },
        });
      } catch {
        return resolve(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MULTIPART_INVALID' }] }));
      }
      let handled = false;
      let fileSeen = false;
      // The file part being stored. An abort must END it with an error: busboy does not end its file stream when the
      // request closes early, so storeStream's pipeline would wait forever and its partial chunks would stay (DEVCR
      // MAJOR-1). Destroying it rejects the pipeline, and storeStream deletes the partial file.
      let current: Readable | undefined;
      const abort = (code: string) => {
        current?.destroy(new Error(`upload aborted: ${code}`));
        settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code }] }));
      };
      // An upload may not take longer than this (the cleanup's in-flight threshold depends on it).
      const deadline = setTimeout(() => {
        abort('UPLOAD_TOO_SLOW');
        request.destroy();
      }, uploadDeadlineMs(this.options.MODEL_UPLOAD_MAX_DURATION_S));
      deadline.unref();
      const settle = (r: Result<{ id: ObjectId; size: number; sha256: string; fileName: string }, AppError>) => {
        clearTimeout(deadline);
        if (handled) return;
        handled = true;
        resolve(r);
      };
      bb.on('file', (field, stream, info) => {
        // First: a body that ends early fails this stream on every path below, also the ones that only drain it.
        stream.on('error', () => undefined);
        if (field !== 'file' || handled) {
          stream.resume();
          return settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] }));
        }
        fileSeen = true;
        current = stream;
        const fileName = safeFileName(info.filename);
        storeStream(this.mongo.db(), stream, { ownerId, fileName }, max).then(
          (r) => {
            if (!handled) return settle(ok({ ...r, fileName }));
            // Refused or interrupted after the part ended: nobody will use what was just stored.
            void deleteFile(this.mongo.db(), r.id).catch((e: unknown) => this.leftForCleanup(e));
          },
          (e: unknown) =>
            settle(
              e instanceof FileTooLargeError
                ? err({ code: 'FILE_TOO_LARGE', params: { fileName, maxMegabytes: Math.floor(max / MB) } })
                : isDatabaseUnavailable(e)
                  ? err({ code: 'SERVICE_UNAVAILABLE', retryAfterSeconds: DATABASE_RETRY_AFTER_S })
                  : err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] }),
            ),
        );
      });
      bb.on('filesLimit', () => undefined);
      bb.on('partsLimit', () => undefined);
      bb.on('error', () => abort('MULTIPART_INVALID'));
      bb.on('close', () => {
        if (!fileSeen) settle(err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] }));
      });
      onRequestLost(request, () => {
        lost = true;
        abort('UPLOAD_INTERRUPTED');
      });
      request.pipe(bb);
    });
    if (!stored.ok) {
      // Stop reading a body we refused (the rest of a too-large file); the response closes the connection.
      request.unpipe();
      return stored;
    }
    const file = stored.value;
    if (file.size === 0) {
      await deleteFile(this.mongo.db(), file.id);
      return err({
        code: 'FILE_TYPE_MISMATCH',
        params: { fileName: file.fileName },
        errors: [{ pointer: '/file', code: 'FILE_EMPTY' }],
      });
    }

    const now = new Date();
    const session = this.mongo.startSession();
    try {
      const operation = await session.withTransaction(async () => {
        const doc: UploadDocument = {
          _id: file.id,
          ownerId,
          key,
          fileName: file.fileName,
          size: file.size,
          sha256: file.sha256,
          fileType: null,
          state: 'checking',
          operationId: '',
          created: now,
          expiresAt: new Date(now.getTime() + this.options.MODEL_UPLOAD_TTL_H * 3600_000),
          modelId: null,
        };
        const view = await this.operations.start(session, {
          kind: 'file-check',
          initiatorId: ownerId,
          input: { uploadId: file.id.toHexString() } satisfies FileCheckPayload,
          resource: { type: 'model-upload', id: file.id.toHexString() },
        });
        if (lost) throw new RequestLostError();
        await this.uploads().insertOne({ ...doc, operationId: view.id }, { session });
        return view;
      });
      return ok({ operation, replay: false });
    } catch (e) {
      if (!isDuplicateKey(e)) {
        // #737: after an unknown commit the record may point to the file. It stays; the cleanup removes a file that
        // no record names (AS-06).
        if (!isCommitUnknown(e)) await deleteFile(this.mongo.db(), file.id);
        if (e instanceof RequestLostError)
          return err({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }] });
        throw e;
      }
      // Same key from the same owner: the first upload wins, this copy is dropped either way.
      await deleteFile(this.mongo.db(), file.id);
      const first = await this.uploads().findOne({ ownerId, key });
      if (first === null) throw e;
      if (first.fileName !== file.fileName || first.size !== file.size || first.sha256 !== file.sha256)
        return err({ code: 'IDEMPOTENCY_KEY_MISMATCH' });
      const op = await this.operations.get(first.operationId);
      if (op === null) throw e;
      return ok({ operation: toView(op), replay: true });
    } finally {
      await session.endSession();
    }
  }

  private leftForCleanup(error: unknown): void {
    this.logger.warn(
      { 'event.dataset': 'mish.models', 'event.action': 'upload-delete-failed', err: error },
      'file of an unfinished upload not deleted: left for the cleanup',
    );
  }

  /**
   * A file-check that could not be done (clamd down the whole time): the file is given up, deleted and `failed`, so
   * createModel answers UPLOAD_UNKNOWN instead of FILE_SCAN_PENDING for 24 h (DEVCR NIT 1). A file already checked
   * stays.
   */
  private async giveUp(db: Db, id: ObjectId): Promise<void> {
    await this.uploads(db).updateOne({ _id: id, state: 'checking' }, { $set: { state: 'failed' } });
    await this.deleteRefused(db, id);
  }

  private async deleteRefused(db: Db, id: ObjectId): Promise<void> {
    // `failed` also from an earlier call whose file delete did not get through.
    if ((await this.uploads(db).countDocuments({ _id: id, state: 'failed' }, { limit: 1 })) > 0)
      await deleteFile(db, id);
  }

  /** The file-check job: type by content, antivirus, fail closed. */
  private async inspect(ctx: OperationContext<FileCheckPayload>) {
    const id = new ObjectId(ctx.payload.uploadId);
    const uploads = this.uploads(ctx.db);
    const upload = await uploads.findOne({ _id: id });
    if (upload === null) throw new OperationFailedError({ code: 'NOT_FOUND' });
    const fileName = upload.fileName;
    // The verdict and the reason commit together; the file goes only after that (onFinished, #566).
    const refuse = async (error: AppError): Promise<never> => {
      await this.fenced(ctx, async (session) => {
        await uploads.updateOne({ _id: id, state: 'checking' }, { $set: { state: 'failed' } }, { session });
        await ctx.fail(session, error);
      });
      throw new OperationFailedError(error);
    };

    if (upload.size > this.options.MODEL_UPLOAD_MAX_BYTES)
      await refuse({
        code: 'FILE_TOO_LARGE',
        params: { fileName, maxMegabytes: Math.floor(this.options.MODEL_UPLOAD_MAX_BYTES / MB) },
      });
    // Antivirus first (D3): any file, whatever its type, is scanned, and malware is reported and audited as such.
    const scan = await scanStep(ctx, () => virusScanStep(this.scanner, openDownload(ctx.db, id), ctx.signal));
    if (!scan.clean) {
      const malware = scan.verdict.verdict === 'infected';
      this.audit.record({
        action: 'virus-scan',
        outcome: 'failure',
        userId: upload.ownerId,
        entity: { type: 'model-upload', id: ctx.payload.uploadId, name: fileName },
        reason: malware ? 'MALWARE_DETECTED' : 'FILE_TOO_LARGE',
        file: { sha256: upload.sha256, size: upload.size },
        ...(scan.verdict.verdict === 'infected' ? { signature: scan.verdict.signature } : {}),
      });
      this.logger.warn(
        { 'event.dataset': 'mish.models', 'event.action': 'file-rejected', 'mish.upload.id': ctx.payload.uploadId },
        malware ? 'upload infected: deleted' : 'upload over the scan limit: deleted',
      );
      await refuse(
        malware
          ? { code: 'MALWARE_DETECTED', params: { fileName } }
          : {
              code: 'FILE_TOO_LARGE',
              params: { fileName, maxMegabytes: Math.floor(this.options.MODEL_UPLOAD_MAX_BYTES / MB) },
            },
      );
    }

    await ctx.progress(70, 'TYPE_CHECK');
    const head = await readHead(ctx.db, id, upload.size, SNIFF_BYTES);
    const detection = detectFileType(head, upload.size);
    const errors = (findings: readonly FileFinding[]) =>
      findings
        .filter((f) => f.severity === 'error')
        .map((f) => ({ pointer: '/file', code: f.code, ...(f.params === undefined ? {} : { params: f.params }) }));
    // #721: a CSV in another encoding says so, also when only a line past the head tells.
    if (detection.type === 'csv' && upload.size <= MAX_CSV_BYTES && decodeText(await readAll(ctx.db, id)) === null)
      await refuse({
        code: 'FILE_TYPE_MISMATCH',
        params: { fileName },
        errors: [{ pointer: '/file', code: 'CSV_ENCODING' }],
      });
    if (detection.type === null || errors(detection.findings).length > 0)
      await refuse({ code: 'FILE_TYPE_MISMATCH', params: { fileName }, errors: errors(detection.findings) });
    const fileType = detection.type!;
    if (fileType === 'csv' && upload.size > MAX_CSV_BYTES)
      await refuse({ code: 'FILE_TOO_LARGE', params: { fileName, maxMegabytes: MAX_CSV_BYTES / MB } });
    if (fileType === 'glb') {
      // #605: a model the viewer cannot show is refused here, from its JSON chunk alone.
      const length = glbJsonLength(head, upload.size);
      if (length !== null && length > MAX_GLB_JSON_BYTES)
        this.logger.warn(
          { 'event.dataset': 'mish.models', 'event.action': 'glb-not-checked', 'mish.upload.id': ctx.payload.uploadId },
          'GLB JSON chunk over the read limit: extensions not checked',
        );
      else if (length !== null) {
        const end = GLB_JSON_START + length;
        const bytes = end <= head.length ? head : await readHead(ctx.db, id, upload.size, end);
        const json = parseGlbJson(bytes.subarray(GLB_JSON_START, end));
        const compression = refusedGlbCompression(json);
        if (compression !== null)
          await refuse({ code: 'MODEL_COMPRESSION_UNSUPPORTED', params: { fileName, compression } });
        if (glbHasNothingToDraw(json))
          await refuse({
            code: 'FILE_TYPE_MISMATCH',
            params: { fileName },
            errors: [{ pointer: '/file', code: 'GLB_NO_GEOMETRY' }],
          });
      }
    }
    if (fileType === 'obj') {
      // Streamed: a 150 MB OBJ is never decoded whole.
      const inspector = new ObjInspector();
      const decoder = new StringDecoder('utf8');
      for await (const chunk of openDownload(ctx.db, id)) inspector.feed(decoder.write(chunk as Buffer));
      inspector.feed(decoder.end());
      const objErrors = errors(inspector.finish());
      if (objErrors.length > 0) await refuse({ code: 'FILE_TYPE_MISMATCH', params: { fileName }, errors: objErrors });
    }

    if (
      (fileType === 'png' || fileType === 'jpeg') &&
      (await pictureIsBroken(fileType, () => openDownload(ctx.db, id), ctx.signal))
    )
      await refuse({
        code: 'IMAGE_INVALID',
        params: { fileName },
        errors: [{ pointer: '/file', code: 'IMAGE_BROKEN' }],
      });

    const result: FileCheckResult = {
      uploadId: ctx.payload.uploadId,
      fileName,
      size: upload.size,
      fileType,
      expiresAt: upload.expiresAt.toISOString(),
    };
    const outcome = { resource: { type: 'model-upload' as const, id: ctx.payload.uploadId }, result };
    // Clean: only now may a model use the file. Fenced, so a stale attempt cannot mark it (W7 DEVCR M2).
    await this.fenced(ctx, async (session) => {
      await uploads.updateOne({ _id: id, state: 'checking' }, { $set: { state: 'clean', fileType } }, { session });
      await ctx.succeed(session, outcome);
    });
    return outcome;
  }

  /** A transaction of the job: it commits only while the job holds its lease. */
  private async fenced(
    ctx: OperationContext<FileCheckPayload>,
    work: (session: ClientSession) => Promise<void>,
  ): Promise<void> {
    const session = ctx.client.startSession();
    try {
      await session.withTransaction(async () => {
        await ctx.fence(session);
        await work(session);
      });
    } finally {
      await session.endSession();
    }
  }

  /** Checked uploads of an owner, for createModel / updateModel (ADR 0005 R30). */
  findForOwner(ids: readonly ObjectId[], session?: ClientSession): Promise<UploadDocument[]> {
    return this.uploads()
      .find({ _id: { $in: [...ids] } }, session === undefined ? {} : { session })
      .toArray();
  }
}
