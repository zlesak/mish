import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { Request } from 'express';
import {
  MongoNetworkError,
  MongoServerSelectionError,
  ObjectId,
  type ClientSession,
  type Collection,
  type Db,
  type MongoClient,
} from 'mongodb';
import {
  AuditLog,
  decide,
  err,
  IDEMPOTENCY_KEY,
  isDuplicateKey,
  KIT_AUDIT,
  KIT_LOGGER,
  KIT_MATRIX,
  KIT_MONGO,
  ok,
  ROLES,
  virusScanStep,
  isCommitUnknown,
  type AppError,
  type Logger,
  type PermissionMatrix,
  type Principal,
  type Result,
  type Role,
  type VirusScanner,
  versionProblem,
  withTransaction,
} from '@mish/service-kit';
import { safeFileName } from '@mish/model-files';
import {
  OperationFailedError,
  OperationsService,
  toView,
  type OperationContext,
  type OperationView,
  SCAN_RETRY,
  scanStep,
} from '../../operations';
import { ModelsPublicApi } from '../../models';
import { receiveSingleFile, storageFailure } from '../../../shared/receive-single-file';
import { RequestLostError } from '../../../shared/request-lost';
import { chapterFacts } from '../access';
import { chapterLocation, idSchema, type ChapterDocument } from '../chapter';
import { ChaptersService } from '../chapters.service';
import type { WriteCheck } from '../chapter-store';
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
import { importMoodleArchive, NothingImportedError, type ImportSummary } from './importer';
import {
  composeImport,
  droppedMainAreas,
  FORM_FIELDS,
  parseTarget,
  type FormFields,
  type ImportMode,
  type ImportTarget,
} from './into-chapter';
import { ArchiveRejectedError } from './limits';
import { IMPORT_OPTIONS, IMPORT_VIRUS_SCANNER, type ImportOptions } from './options';

interface ImportPayload {
  readonly importId: string;
}

/** common.yaml MoodleImportSummary. */
export interface MoodleImportSummary extends ImportSummary {
  readonly chapterId: string;
  /** PV-12 (R93): a new chapter, or how the import was written into an existing one. */
  readonly mode: 'new' | ImportMode;
}

/** The matrix actions of an import (docs/security/permissions.yaml); the module decides exactly one of them. */
const NEW_ACTIONS = ['chapter.import-moodle'] as const;
/** ADR 0010 R106 (#394): a co-author (`edit`) imports into the chapter she may edit, like its owner. */
const TARGET_ACTIONS = ['chapter.import-moodle-existing', 'chapter.import-moodle-existing-collaborator'] as const;

export type ImportOutcome = { readonly operation: OperationView; readonly replay: boolean };

const KIND = 'chapter-import-moodle';
const invalid = (pointer: string, code: string): Result<never, AppError> =>
  err({ code: 'REQUEST_INVALID', errors: [{ pointer, code }] });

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
  // #978: the error of a chapter without content, with every part left out, in all three ways of importing.
  if (e instanceof NothingImportedError)
    return {
      code: 'CONTENT_INVALID',
      errors: [
        { pointer: '/content/blocks', code: 'CHAPTER_CONTENT_EMPTY' },
        ...e.skipped.map(({ code, source, params }) => ({
          pointer: '/file',
          code,
          params: { ...params, ...(source === undefined ? {} : { source }) },
        })),
      ],
    };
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

/** The name of the file for the summary, the audit and a book without titles. */
const safeName = (name: string | undefined): string => (name?.trim() ? safeFileName(name) : 'moodle.zip');

/** PV-12, OPS-006: a repeat goes to the same place (a new chapter, or the same target, version and mode). */
const sameDestination = (first: ImportDocument, target: ImportTarget | null): boolean => {
  const before = first.target ?? null;
  if (before === null || target === null) return before === target;
  return first.chapterId === target.chapterId && before.version === target.version && before.mode === target.mode;
};

/** The facts of a target chapter for chapter.import-moodle-existing (owner / not-owner over it). */
const targetFacts = (doc: ChapterDocument, principal: Principal) => {
  const facts = chapterFacts(doc, principal, [], new Date());
  return { ...facts, conditions: { ...facts.conditions, 'import-target': true } };
};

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
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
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
      scanRetry: SCAN_RETRY,
      timeoutMs: this.options.CLAMD_TIMEOUT_MS + this.options.MOODLE_IMPORT_TIMEOUT_MS,
      run: (ctx) => this.run(ctx),
      // The archive of an import that could not be done; a chapter already written stays.
      onFailed: ({ payload, db }) => this.finish(db, new ObjectId(payload.importId)),
      // Only after the final state: a second run needs the archive to reach the same result (#566).
      onFinished: ({ payload, db }) => this.finish(db, new ObjectId(payload.importId)),
    });
  }

  /**
   * PV-12: which of the two actions applies is decided here, on the real target (the guard could only gate the roles,
   * ImportGateLoader), before anything is stored. Audited like a refusal of the guard (AUD-005). A target that does not
   * exist is a plain 404 (nothing was refused), a foreign one 403 (a teacher sees every chapter, R35), an old version 409.
   * A key already used is not judged by the version (#569): the import it started may be what changed the chapter.
   * The stored record then decides, once the archive is read: the same request or IDEMPOTENCY_KEY_MISMATCH.
   */
  private async authorize(
    principal: Principal,
    target: ImportTarget | null,
    key: string,
  ): Promise<Result<void, AppError>> {
    if (target === null) return this.decided(principal, NEW_ACTIONS, undefined, { type: 'chapter' });
    const doc = await this.chapters.get(target.chapterId);
    if (doc === null) return err({ code: 'NOT_FOUND' });
    const allowed = this.decided(principal, TARGET_ACTIONS, doc, { type: 'chapter', id: doc._id, name: doc.name });
    if (!allowed.ok) return allowed;
    if (
      doc.version !== target.version &&
      (await this.imports().countDocuments({ ownerId: principal.sub, key }, { limit: 1 })) === 0
    )
      return err(versionProblem(doc));
    return ok(undefined);
  }

  private decided(
    principal: Principal,
    actions: readonly string[],
    doc: ChapterDocument | undefined,
    entity: { type: string; id?: string; name?: string },
  ): Result<void, AppError> {
    const decision = decide(
      this.matrix,
      actions,
      principal,
      doc === undefined ? undefined : targetFacts(doc, principal),
    );
    // Without a target only an unconditional cell counts (a deferred allow is never a decision here).
    if (decision.ok && !decision.value.deferred) return ok(undefined);
    const code = decision.ok ? 'NOT_PERMITTED' : decision.error.code;
    this.audit.record({
      action: 'import',
      outcome: 'denied',
      userId: principal.sub,
      reason: `${code}: ${decision.ok ? 'conditional cell without a target' : decision.error.reason}`,
      permissions: actions,
      entity,
    });
    return err({ code });
  }

  /**
   * The write-time permission (S9) of whoever started the import, with the roles they had then: the owner of the
   * chapter may have changed meanwhile, or a co-author lost her right (T-B7-15). Same decision as at the start
   * (chapter.import-moodle-existing, chapter.import-moodle-existing-collaborator).
   * The roles are the start token's on purpose (DEVCR-PV-12 NIT 5): the app has no live role source. The users store is
   * a mirror written from the caller's own tokens (UsersService.record, throttled), so during the import it holds the
   * roles of the token that started it; re-reading it would cost a read and catch nothing. A role taken away in
   * Keycloak counts from the user's next token, as for every other request (an access token lives 300 s).
   */
  private writeCheck(initiator: Principal): WriteCheck {
    return (doc) =>
      decide(this.matrix, TARGET_ACTIONS, initiator, targetFacts(doc, initiator)).ok ? null : { code: 'NOT_PERMITTED' };
  }

  async receive(
    request: Request,
    principal: Principal,
    key: string | undefined,
  ): Promise<Result<ImportOutcome, AppError>> {
    const ownerId = principal.sub;
    if (key === undefined || !IDEMPOTENCY_KEY.test(key))
      return err({
        code: 'REQUEST_INVALID',
        errors: [{ parameter: 'Idempotency-Key', code: key === undefined ? 'REQUIRED' : 'PATTERN' }],
      });
    const max = this.options.MOODLE_IMPORT_MAX_BYTES;
    type Stored = {
      id: ObjectId;
      size: number;
      sha256: string;
      fileName: string;
      mainModelId: string | null;
      target: ImportTarget | null;
    };
    const stored = await receiveSingleFile<Stored>(
      request,
      { maxBytes: max, maxDurationS: this.options.MOODLE_IMPORT_MAX_DURATION_S, fieldNames: FORM_FIELDS },
      (part) => {
        const fields: FormFields = part.fields;
        // The target and the model come first (the archive is streamed, nothing is kept to wait for a later field).
        const target = parseTarget(fields);
        if (!target.ok) return target;
        const mainModelId = target.value === null ? fields.mainModelId : undefined;
        if (target.value === null) {
          if (mainModelId === undefined) return invalid('/mainModelId', 'MAIN_MODEL_BEFORE_FILE');
          if (!idSchema.safeParse(mainModelId).success) return invalid('/mainModelId', 'PATTERN');
        }
        const fileName = safeName(part.fileName);
        // PV-12: decided before a byte is stored (the stream waits meanwhile).
        return this.authorize(principal, target.value, key).then(async (allowed) => {
          if (!allowed.ok) return allowed;
          if (part.answered()) return invalid('/file', 'UPLOAD_INTERRUPTED');
          const db = this.mongo.db();
          try {
            const r = await storeArchive(db, part.stream, { ownerId, fileName }, max);
            return ok({
              value: { ...r, fileName, mainModelId: mainModelId ?? null, target: target.value },
              discard: () => deleteArchive(db, r.id).catch((e: unknown) => this.leftForCleanup(e)),
            });
          } catch (e) {
            return err(storageFailure(e, e instanceof ArchiveTooLargeError, fileName, max));
          }
        });
      },
      (fields: FormFields) => {
        const target = parseTarget(fields);
        if (!target.ok) return target.error;
        const pointer = target.value === null && fields.mainModelId === undefined ? '/mainModelId' : '/file';
        return { code: 'REQUEST_INVALID', errors: [{ pointer, code: 'REQUIRED' }] };
      },
    );
    if (!stored.ok) return stored;
    const { value: file, lost } = stored.value;
    const db = this.mongo.db();
    if (file.size === 0) {
      await deleteArchive(db, file.id);
      // FILE_EMPTY as for models and pictures: the client sends a file with content once more (#1039).
      return err({
        code: 'ARCHIVE_REJECTED',
        params: { reason: 'empty', fileName: file.fileName },
        errors: [{ pointer: '/file', code: 'FILE_EMPTY' }],
      });
    }
    // CH-005, first time: the model of a new chapter exists (again in the job, where the chapter is written).
    if (file.mainModelId !== null && (await this.models.getAreas(file.mainModelId)) === null) {
      await deleteArchive(db, file.id);
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/mainModelId', code: 'MODEL_NOT_FOUND' }] });
    }

    try {
      const operation = await withTransaction(this.mongo, async (session) => {
        // A new chapter's id is fixed up front (a retried job cannot create a second one); a target keeps its own.
        const chapterId = file.target?.chapterId ?? new ObjectId().toHexString();
        const view = await this.operations.start(session, {
          kind: KIND,
          initiatorId: ownerId,
          input: { importId: file.id.toHexString() } satisfies ImportPayload,
          resource: { type: 'chapter', id: chapterId },
        });
        if (lost()) throw new RequestLostError();
        await this.imports().insertOne(
          {
            _id: file.id,
            ownerId,
            key,
            fileName: file.fileName,
            size: file.size,
            sha256: file.sha256,
            mainModelId: file.mainModelId,
            target: file.target === null ? null : { version: file.target.version, mode: file.target.mode },
            initiatorRoles: ROLES.filter((r) => principal.roles.has(r)),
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
      // #737: after an unknown commit the import may be on its way and needs its archive. It stays; the cleanup removes
      // an archive that no record names (AS-06).
      if (!isCommitUnknown(e)) await deleteArchive(db, file.id);
      if (e instanceof RequestLostError) return invalid('/file', 'UPLOAD_INTERRUPTED');
      if (!isDuplicateKey(e)) throw e;
      const first = await this.imports().findOne({ ownerId, key });
      if (first === null) throw e;
      if (
        first.fileName !== file.fileName ||
        first.size !== file.size ||
        first.sha256 !== file.sha256 ||
        first.mainModelId !== file.mainModelId ||
        !sameDestination(first, file.target)
      )
        return err({ code: 'IDEMPOTENCY_KEY_MISMATCH' });
      const op = await this.operations.get(first.operationId);
      if (op === null) throw e;
      return ok({ operation: toView(op), replay: true });
    }
  }

  private leftForCleanup(error: unknown): void {
    this.logger.warn(
      { 'event.dataset': 'mish.chapters', 'event.action': 'upload-delete-failed', err: error },
      'archive of an unfinished upload not deleted: left for the cleanup',
    );
  }

  private async finish(db: Db, id: ObjectId): Promise<void> {
    await deleteArchive(db, id);
    await db.collection<ImportDocument>(IMPORTS_COLLECTION).updateOne({ _id: id }, { $set: { state: 'done' } });
  }

  /**
   * The job. The chapter and the operation's result commit together; the archive is deleted after the final state
   * (onFinished), so a retry after clamd was down, or after a lost write, still has it.
   */
  private async run(ctx: OperationContext<ImportPayload>) {
    const id = new ObjectId(ctx.payload.importId);
    const doc = await ctx.db.collection<ImportDocument>(IMPORTS_COLLECTION).findOne({ _id: id });
    if (doc === null) throw new OperationFailedError({ code: 'NOT_FOUND' });
    const { fileName } = doc;
    const entity = { type: 'chapter-import', id: ctx.payload.importId, name: fileName };

    // D3: the whole archive is scanned first; clamd unpacks archives itself (its own limits, AlertExceedsMax).
    const scan = await scanStep(ctx, () => virusScanStep(this.scanner, openArchive(ctx.db, id), ctx.signal));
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
        emptyPagesCount: doc.target?.mode !== 'replace',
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
    const target = doc.target ?? null;
    const outcome = {
      resource: { type: 'chapter' as const, id: doc.chapterId, location: chapterLocation(doc.chapterId) },
      result: {
        chapterId: doc.chapterId,
        mode: target === null ? ('new' as const) : target.mode,
        ...imported.summary,
      } satisfies MoodleImportSummary,
    };
    const worker = {
      client: ctx.client,
      db: ctx.db,
      fence: (s: ClientSession) => ctx.fence(s),
      succeed: (s: ClientSession) => ctx.succeed(s, outcome),
    };
    let written;
    if (target === null) {
      if (doc.mainModelId === null) throw new OperationFailedError({ code: 'INTERNAL_ERROR' });
      written = await this.chapters.createImported(
        { name: imported.name, description: null, content: imported.content, mainModelId: doc.mainModelId },
        { id: doc.chapterId, ownerId: doc.ownerId, worker },
      );
    } else {
      // PV-12 (R93, CH-040, S9): an updateChapter save over the version the import started with, the permission of
      // the one who started it decided again on the chapter as the write finds it.
      const initiator: Principal = { sub: doc.ownerId, roles: new Set<Role>(doc.initiatorRoles ?? []) };
      written = await this.chapters.updateImported(
        { id: doc.chapterId, version: target.version, actorId: doc.ownerId, worker, check: this.writeCheck(initiator) },
        (current, historyIds) => {
          const tag = ctx.payload.importId.slice(-6);
          const composed = composeImport(current, imported.content, target.mode, tag, historyIds);
          const count = droppedMainAreas(current, composed);
          // `outcome` is stored by `succeed` in the save's transaction, after this.
          if (count > 0)
            outcome.result.skipped = [...outcome.result.skipped, { code: 'MAIN_AREAS_DROPPED', params: { count } }];
          return composed;
        },
      );
      if (!written.ok && written.error.code === 'NOT_PERMITTED')
        this.audit.record({
          action: 'import',
          outcome: 'denied',
          userId: doc.ownerId,
          reason:
            'NOT_PERMITTED: the chapter changed hands or the right to edit it was taken away during the import (S9, T-B7-15)',
          permissions: TARGET_ACTIONS,
          entity: { type: 'chapter', id: doc.chapterId },
        });
    }
    if (!written.ok) throw new OperationFailedError(await this.namingModels(written.error));
    return outcome;
  }

  /** CH-041: the dialog of an import shows no places, so a lost main area's refusal also carries its model's name. */
  private async namingModels(error: AppError): Promise<AppError> {
    const lost = (error.errors ?? []).filter((e) => e.code === 'MAIN_AREA_MISSING');
    if (lost.length === 0) return error;
    const names = await this.models.getModelNames(lost.map((e) => String(e.params?.['modelId'])));
    const named = error.errors!.map((e) =>
      e.code === 'MAIN_AREA_MISSING'
        ? { ...e, params: { ...e.params, modelName: names.get(String(e.params?.['modelId'])) ?? '' } }
        : e,
    );
    return { ...error, errors: named };
  }
}
