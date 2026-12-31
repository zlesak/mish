import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type Db, type Filter, type MongoClient } from 'mongodb';
import {
  AuditLog,
  DomainEventPublisher,
  err,
  KIT_AUDIT,
  KIT_MONGO,
  ok,
  toProblem,
  type AppError,
  type PendingFilter,
  type Principal,
  type Problem,
  type ProblemFieldError,
  type Result,
  noteIdempotentWrite,
} from '@mish/service-kit';
import {
  areasOf,
  checkFileTree,
  checkMainTexture,
  checkReplacements,
  draftTextures,
  relinkTextures,
  replacedFiles,
  uploadIdsOf,
  type AreaMapping,
  type InputFileDesc,
  type RelinkReport,
  type TextureDrafts,
} from '@mish/model-files';
import { normalizeSearchText } from '@mish/content';
import { UsersPublicApi } from '../users';
import { OperationFailedError, OperationsService, type OperationContext, type OperationView } from '../operations';
import { deleteFiles, readAll } from './file-store';
import { literalRegex } from '../../shared/query-text';
import {
  LIST_PROJECTION,
  IN_USE,
  isPerpendicular,
  MODELS_COLLECTION,
  NOT_IN_USE,
  modelLocation,
  previousFileIds,
  toObjectId,
  UPLOADS_COLLECTION,
  type ListQuery,
  type ModelDocument,
  type ModelInput,
  type ModelOrientation,
  type ModelPicture,
  type PendingPicture,
  type PictureInput,
  type PictureSource,
  type PictureView,
  type ImpactInput,
  type ModelUpdate,
  type UploadDocument,
} from './model';
import { MAX_IMPACT_ITEMS, quizImpacts, type QuizImpact } from './impact';
import { distinctCsvIds, MAX_PREVIEW_CSV_FILES, readCsvs, storedTree } from './tree-files';
import { OwnerDirectory } from './options';
import {
  deletePictureFiles,
  releasePicture,
  removeModelPictures,
  removePicture,
  takePicture,
} from './pictures/picture-store';
import {
  AttemptSnapshotFiles,
  ModelChapterAreaLinks,
  ModelQuizQuestions,
  type ChapterAreaLinkLoss,
  type SnapshotTransaction,
} from './ports';
import { ModelConversion, type ConversionOutcome } from './processing/convert/conversion';

interface ProcessingPayload {
  readonly modelId: string;
  /** First upload (the model is removed when processing fails) or a replacement (the old files stay). */
  readonly mode: 'create' | 'replace';
}

/** Events of the module (docs/events.md "Modely"), all version 1; data carry ids and names only (T-B3-06). */
type ModelEventType = 'ModelChanged' | 'ModelPublished' | 'ModelUnpublished' | 'ModelDeleted';

const MAX_BATCH = 20;
/** model.yaml `maxItems` of `relinked`, `removed` and `added`. */
const MAX_RELINK_ITEMS = 1000;

/** MOD-031: the 422 for `areaMapping` entries that are not "a removed area → a new area of the same texture". */
const mappingInvalid = (errors: readonly { readonly index: number }[]): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: errors.map((e) => ({ pointer: `/areaMapping/${e.index}`, code: 'AREA_MAPPING_INVALID' })),
});

const PROCESSING_ATTEMPTS = 3;

/**
 * The `models` module's core: models as drafts or published (#46), created from checked uploads (R30), processed by the
 * `model-processing` operation (MOD-002, FILE-010 on the server), versioned (MOD-018, R36), deleted only when unused
 * (MOD-010, decided at the write against the usage projection, R27 / W7-B).
 */
@Injectable()
export class ModelsService implements OnModuleInit {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly events: DomainEventPublisher,
    private readonly operations: OperationsService,
    private readonly owners: OwnerDirectory,
    private readonly users: UsersPublicApi,
    private readonly conversion: ModelConversion,
    // Ports of `quizzes` and `chapters` (ports.ts): optional so a test may build ModelsModule alone; the preview
    // refuses without them instead of reporting "no impact".
    @Optional() @Inject(ModelQuizQuestions) private readonly quizQuestions?: ModelQuizQuestions,
    @Optional() @Inject(ModelChapterAreaLinks) private readonly chapterLinks?: ModelChapterAreaLinks,
    // The `assessment` port (MOD-026): without it a replacement keeps the old tree.
    @Optional() @Inject(AttemptSnapshotFiles) private readonly snapshots?: AttemptSnapshotFiles,
  ) {}

  models(db: Db = this.mongo.db()): Collection<ModelDocument> {
    return db.collection<ModelDocument>(MODELS_COLLECTION);
  }

  private uploads(db: Db = this.mongo.db()): Collection<UploadDocument> {
    return db.collection<UploadDocument>(UPLOADS_COLLECTION);
  }

  onModuleInit(): void {
    this.operations.registerKind<ProcessingPayload>('model-processing', {
      cancellable: false,
      maxAttempts: PROCESSING_ATTEMPTS,
      run: (ctx) => this.process(ctx),
      onFailed: (failed) => this.failProcessing(failed),
    });
  }

  private async inTransaction<T>(work: (session: ClientSession) => Promise<T>, client = this.mongo): Promise<T> {
    const session = client.startSession();
    try {
      return await session.withTransaction(() => work(session));
    } finally {
      await session.endSession();
    }
  }

  private publish(session: ClientSession, type: ModelEventType, doc: ModelDocument, version = doc.version) {
    const id = doc._id.toHexString();
    const data =
      type === 'ModelChanged'
        ? { modelId: id, name: doc.name, state: doc.state, version, ownerId: doc.ownerId }
        : { modelId: id, name: doc.name, version };
    return this.events.publish(session, { type, version: 1, aggregate: { type: 'model', id }, data });
  }

  // ------------------------------------------------------------------------------------------------------- reading

  async get(id: string): Promise<ModelDocument | null> {
    const oid = toObjectId(id);
    return oid === null ? null : this.models().findOne({ _id: oid });
  }

  /** The list filter of the matrix (README "výpisy nevracejí 403"): published for a student, everything otherwise. */
  private accessFilter(filter: PendingFilter): Filter<ModelDocument> | null {
    if (filter.unrestricted) return {};
    const alternatives = filter.anyOf.map(({ when }) => {
      const clause: Filter<ModelDocument> = {};
      for (const condition of when) {
        if (condition === 'published') clause.state = 'published';
        else if (condition === 'draft') clause.state = 'draft';
        // Fail closed: a condition this list cannot express must not be dropped.
        else throw new Error(`listModels cannot filter by condition ${condition}`);
      }
      return clause;
    });
    return alternatives.length === 0 ? null : { $or: alternatives };
  }

  async list(query: ListQuery, filter: PendingFilter, principal: Principal) {
    const access = this.accessFilter(filter);
    if (access === null) return { total: 0, page: query.page, elements: [] as ModelDocument[] };
    const where: Filter<ModelDocument>[] = [access];
    for (const text of [query.name, query.searchText]) {
      const key = normalizeSearchText(text ?? '');
      if (key) where.push({ nameKey: { $regex: literalRegex(key) } });
    }
    if (query.state !== undefined) where.push({ state: query.state });
    if (query.creatorId !== undefined) where.push({ creatorId: { $in: query.creatorId } });
    // model.yaml: a case- and accent-insensitive part of the author's name (`creatorNameKey`), literal like the
    // chapters filter (DEVCR-M2-9 MINOR-3).
    const creatorName = normalizeSearchText(query.creatorName ?? '');
    if (creatorName) where.push({ creatorNameKey: { $regex: literalRegex(creatorName) } });
    if (query.ownerId !== undefined) where.push({ ownerId: query.ownerId });
    const range = (from?: string, to?: string) => ({
      ...(from === undefined ? {} : { $gte: new Date(from) }),
      ...(to === undefined ? {} : { $lte: new Date(to) }),
    });
    if (query.createdFrom !== undefined || query.createdTo !== undefined)
      where.push({ created: range(query.createdFrom, query.createdTo) });
    if (query.updatedFrom !== undefined || query.updatedTo !== undefined)
      where.push({ updated: range(query.updatedFrom, query.updatedTo) });
    // Filter Použití: teachers and admins only (model.read-usage); a student's parameter is ignored (model.yaml).
    if (query.inUse !== undefined && (principal.roles.has('teacher') || principal.roles.has('admin')))
      where.push(query.inUse === 'true' ? IN_USE : NOT_IN_USE);
    const all: Filter<ModelDocument> = { $and: where };
    const sortField =
      query.sortBy === 'name' ? 'nameKey' : query.sortBy === 'creatorName' ? 'creatorNameKey' : query.sortBy;
    const dir = query.sortDir === 'asc' ? 1 : -1;
    const [elements, total] = await Promise.all([
      this.models()
        .find(all, { projection: LIST_PROJECTION })
        .sort({ [sortField]: dir, _id: dir })
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.models().countDocuments(all),
    ]);
    return { total, page: query.page, elements };
  }

  /** MOD-014: in the order of `ids`, duplicates once, missing or not visible left out. */
  async byIds(ids: readonly string[], filter: PendingFilter): Promise<ModelDocument[]> {
    const access = this.accessFilter(filter);
    if (access === null) return [];
    const unique = [...new Set(ids)].slice(0, MAX_BATCH);
    const oids = unique.map(toObjectId).filter((o): o is ObjectId => o !== null);
    const docs = await this.models()
      .find({ $and: [access, { _id: { $in: oids } }] })
      .toArray();
    const byId = new Map(docs.map((d) => [d._id.toHexString(), d]));
    return unique.map((id) => byId.get(id)).filter((d): d is ModelDocument => d !== undefined);
  }

  // ------------------------------------------------------------------------------------------- create and update

  /**
   * R30: the tree must name the caller's own checked, unused uploads – or, replacing files (MOD-022), files of the
   * model's current tree, which stay. Unknown, foreign, failed or used → 422 UPLOAD_UNKNOWN; still checking → 409
   * FILE_SCAN_PENDING. Reserves the new uploads for `modelId` in the session; kept files are the model's already.
   */
  private async reserveUploads(
    tree: InputFileDesc,
    owner: string,
    modelId: string,
    session: ClientSession,
    current: ModelDocument | null = null,
  ): Promise<Result<Map<string, UploadDocument>, AppError>> {
    const checked = await this.checkUploads(tree, owner, session, current);
    if (!checked.ok) return checked;
    const usable = checked.value;
    const fresh = [...usable.values()].filter((u) => u.modelId === null).map((u) => u._id);
    // Reserve: a concurrent createModel with the same uploads finds them used (conditional write).
    const reserved = await this.uploads().updateMany(
      { _id: { $in: fresh }, ownerId: owner, modelId: null, state: 'clean' },
      { $set: { modelId } },
      { session },
    );
    if (reserved.modifiedCount !== fresh.length)
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/files', code: 'UPLOAD_UNKNOWN' }] });
    return ok(usable);
  }

  /**
   * R30 without reserving (reserveUploads, previewModelImpact): the tree names the caller's own checked, unused
   * uploads in a valid structure. Unknown, foreign, failed or used → 422 UPLOAD_UNKNOWN; checking → 409.
   *
   * MOD-022 (#244): with `current` (updateModel, previewModelImpact) a node may also name a file of that model's
   * current tree, whoever uploaded it (an admin edits a teacher's model): it stays. Never the converted GLB (it is
   * derived from the model file, not a node), a file of an older tree only (MOD-020) or of another model.
   */
  private async checkUploads(
    tree: InputFileDesc,
    owner: string,
    session?: ClientSession,
    current: ModelDocument | null = null,
  ): Promise<Result<Map<string, UploadDocument>, AppError>> {
    const ids = uploadIdsOf(tree);
    const oids = ids.map(toObjectId).filter((o): o is ObjectId => o !== null);
    const modelId = current?._id.toHexString() ?? null;
    const keepable = new Set(current === null ? [] : current.fileIds.filter((f) => f !== current.viewerFileId));
    const found = await this.uploads()
      .find(
        modelId === null
          ? { _id: { $in: oids }, ownerId: owner }
          : { _id: { $in: oids }, $or: [{ ownerId: owner }, { modelId }] },
        session === undefined ? {} : { session },
      )
      .toArray();
    const kept = (u: UploadDocument) =>
      modelId !== null &&
      u.modelId === modelId &&
      keepable.has(u._id.toHexString()) &&
      (u.state === 'clean' || u.state === 'retained');
    const usable = new Map(
      found
        .filter(
          (u) =>
            (u.ownerId === owner && u.modelId === null && (u.state === 'clean' || u.state === 'checking')) || kept(u),
        )
        .map((u) => [u._id.toHexString(), u]),
    );
    const findings = [
      ...checkFileTree(tree, (id) => {
        const u = usable.get(id);
        // A file still checking has no type yet: its role is checked when it is clean (here it is 409 anyway).
        return u === undefined ? undefined : { fileType: u.fileType ?? 'glb', fileName: u.fileName };
      }),
      ...checkMainTexture(tree),
      ...checkReplacements(tree, current?.files ?? null),
    ];
    const errors: ProblemFieldError[] = findings.map((f) => ({
      pointer: f.pointer ?? '/files',
      code: f.code,
      ...(f.params === undefined ? {} : { params: f.params }),
    }));
    const pending = [...usable.values()].filter((u) => u.state === 'checking');
    if (errors.some((e) => e.code === 'UPLOAD_UNKNOWN')) return err({ code: 'VALIDATION_FAILED', errors });
    if (pending.length > 0)
      return err({ code: 'FILE_SCAN_PENDING', params: { fileNames: pending.map((u) => u.fileName) } });
    if (errors.length > 0) return err({ code: 'VALIDATION_FAILED', errors });
    return ok(usable);
  }

  /**
   * The uploaded picture a save names now belongs to the model (MOD-041): the caller's own and unused, else 422
   * UPLOAD_UNKNOWN. Throws Abort, so the whole save is rolled back.
   */
  private async takeUploadedPicture(
    session: ClientSession,
    input: PictureInput,
    owner: string,
    modelId: string,
  ): Promise<PendingPicture> {
    const taken = await takePicture(this.mongo.db(), session, input.pictureId, owner, modelId);
    if (taken === null)
      throw new Abort({
        code: 'VALIDATION_FAILED',
        errors: [{ pointer: '/picture/pictureId', code: 'UPLOAD_UNKNOWN' }],
      });
    return { ...taken, view: input.view };
  }

  /**
   * MOD-041: a picture saved without `files` names what it was drawn from, and that must still be the model's: the
   * processing switches the files without a new version. With `files` the version and the tree cover it. Throws Abort.
   */
  private checkPictureSource(source: PictureSource | undefined, current: ModelDocument): void {
    if (source === undefined)
      throw new Abort({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/picture/source', code: 'REQUIRED' }] });
    const mainTextureFileId = current.mainTexture?.textureFileId ?? null;
    if (source.modelFileId !== current.files?.id || source.mainTextureFileId !== mainTextureFileId)
      throw new Abort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
  }

  private nameError(raw: string): AppError | null {
    // MOD-006 trim, MOD-007 a model needs a name.
    return raw.trim() === '' ? { code: 'VALIDATION_FAILED', errors: [{ pointer: '/name', code: 'REQUIRED' }] } : null;
  }

  /** MOD-034: the axes of an orientation must be perpendicular (two different axes); null or absent is fine. */
  private orientationError(orientation: ModelOrientation | null | undefined): AppError | null {
    return orientation == null || isPerpendicular(orientation)
      ? null
      : { code: 'VALIDATION_FAILED', errors: [{ pointer: '/orientation/up', code: 'ORIENTATION_NOT_PERPENDICULAR' }] };
  }

  async create(input: ModelInput, principal: Principal): Promise<Result<OperationView, AppError>> {
    const nameProblem = this.nameError(input.name) ?? this.orientationError(input.orientation);
    if (nameProblem !== null) return err(nameProblem);
    const name = input.name.trim();
    const id = new ObjectId();
    const now = new Date();
    // R32: the creator's display name from the known users (recorded by the users interceptor before this handler);
    // null if unknown. No backfill of existing documents.
    const creatorName = await this.users.displayName(principal.sub);
    try {
      const view = await this.inTransaction(async (session) => {
        const reserved = await this.reserveUploads(input.files, principal.sub, id.toHexString(), session);
        if (!reserved.ok) throw new Abort(reserved.error);
        const picture =
          input.picture === undefined
            ? undefined
            : await this.takeUploadedPicture(session, input.picture, principal.sub, id.toHexString());
        const operation = await this.operations.start(session, {
          kind: 'model-processing',
          initiatorId: principal.sub,
          input: { modelId: id.toHexString(), mode: 'create' } satisfies ProcessingPayload,
          resource: { type: 'model', id: id.toHexString(), location: modelLocation(id.toHexString()) },
        });
        const doc: ModelDocument = {
          _id: id,
          name,
          nameKey: normalizeSearchText(name),
          description: input.description ?? null,
          studentDescription: input.studentDescription ?? null,
          state: 'draft',
          processingState: 'processing',
          processingOperationId: operation.id,
          creatorId: principal.sub,
          creatorName,
          creatorNameKey: normalizeSearchText(creatorName ?? ''),
          ownerId: principal.sub,
          created: now,
          updated: now,
          version: 1,
          files: null,
          fileIds: [],
          mainTexture: null,
          otherTextures: [],
          hasTextures: false,
          orientation: input.orientation ?? null,
          picture: null,
          pictureView: null,
          pending: { files: input.files, operationId: operation.id, ...(picture === undefined ? {} : { picture }) },
          usage: { chapters: [], quizzes: [] },
        };
        await this.models().insertOne(doc, { session });
        await noteIdempotentWrite(session, { id: operation.id });
        return operation;
      });
      this.audit.record({
        action: 'create',
        outcome: 'success',
        entity: { type: 'model', id: id.toHexString(), name },
      });
      return ok(view);
    } catch (e) {
      if (e instanceof Abort) return err(e.error);
      throw e;
    }
  }

  /**
   * MOD-018 / F18: the expected version must match, atomically with the write. Without `files` the metadata change is
   * synchronous (an operation that is already succeeded is returned); with `files` the replacement runs as
   * model-processing and the model switches only when it succeeds (MOD-008).
   */
  async update(doc: ModelDocument, input: ModelUpdate, principal: Principal): Promise<Result<OperationView, AppError>> {
    const nameProblem = this.nameError(input.name) ?? this.orientationError(input.orientation);
    if (nameProblem !== null) return err(nameProblem);
    const name = input.name.trim();
    const id = doc._id.toHexString();
    // The guard decided on `doc`: another version, even a newer one (an owner change), is not written on it.
    if (doc.version !== input.version) return err(await this.conflictOrMissing(doc._id));
    // MOD-031: a manual area mapping only with new files, and only "a removed area → a new area of the same texture",
    // decided now against the proposed CSVs (the same pairing model-processing applies), so a wrong one is a 422.
    const areaMapping = input.areaMapping ?? [];
    if (areaMapping.length > 0) {
      const refused = await this.mappingError(doc, input.files, areaMapping, principal);
      if (refused !== null) return err(refused);
    }
    // The picture a synchronous save replaces; its bytes go after the commit.
    let replaced: string | undefined;
    try {
      const view = await this.inTransaction(async (session) => {
        replaced = undefined;
        const current = await this.models().findOne({ _id: doc._id }, { session });
        if (current === null) throw new Abort({ code: 'NOT_FOUND' });
        if (current.version !== input.version)
          throw new Abort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
        // A replacement waits for the running processing; a model whose processing failed may get new files.
        if (input.files !== undefined && current.pending !== null) throw new Abort({ code: 'MODEL_PROCESSING' });
        // MOD-041: a picture alone is a picture of the current files, so there must be some and none on their way.
        if (input.files === undefined && input.picture !== undefined)
          if (current.pending !== null || current.files === null) throw new Abort({ code: 'MODEL_PROCESSING' });
        const set: Partial<ModelDocument> = {
          name,
          nameKey: normalizeSearchText(name),
          description: input.description ?? null,
          studentDescription: input.studentDescription ?? null,
          // MOD-034: absent = unchanged, null = deleted.
          ...(input.orientation === undefined ? {} : { orientation: input.orientation }),
          updated: new Date(),
        };
        let operation: OperationView;
        if (input.files === undefined) {
          if (input.picture !== undefined) {
            this.checkPictureSource(input.picture.source, current);
            const { view, ...picture } = await this.takeUploadedPicture(session, input.picture, principal.sub, id);
            Object.assign(set, { picture, pictureView: view });
            replaced = current.picture?.id;
            if (replaced !== undefined) await removePicture(this.mongo.db(), session, replaced);
          }
          operation = await this.operations.startFinished(session, {
            kind: 'model-processing',
            initiatorId: principal.sub,
            resource: { type: 'model', id, location: modelLocation(id) },
          });
        } else {
          const reserved = await this.reserveUploads(input.files, principal.sub, id, session, current);
          if (!reserved.ok) throw new Abort(reserved.error);
          const picture =
            input.picture === undefined
              ? undefined
              : await this.takeUploadedPicture(session, input.picture, principal.sub, id);
          operation = await this.operations.start(session, {
            kind: 'model-processing',
            initiatorId: principal.sub,
            input: { modelId: id, mode: 'replace' } satisfies ProcessingPayload,
            resource: { type: 'model', id, location: modelLocation(id) },
          });
          Object.assign(set, {
            processingState: 'processing',
            processingOperationId: operation.id,
            pending: {
              files: input.files,
              operationId: operation.id,
              initiatorId: principal.sub,
              ...(areaMapping.length > 0 ? { areaMapping } : {}),
              ...(picture === undefined ? {} : { picture }),
            },
          });
        }
        const updated = await this.models().findOneAndUpdate(
          { _id: doc._id, version: input.version },
          { $set: set, $inc: { version: 1 } },
          { session, returnDocument: 'after' },
        );
        if (updated === null)
          throw new Abort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
        if (input.files === undefined) await this.publish(session, 'ModelChanged', updated);
        await noteIdempotentWrite(session, { id: operation.id });
        return operation;
      });
      if (replaced !== undefined) await deletePictureFiles(this.mongo.db(), [replaced]);
      this.audit.record({ action: 'update', outcome: 'success', entity: { type: 'model', id, name } });
      // AUD-011: the manual relink of removed areas (no content: the model only).
      if (areaMapping.length > 0)
        this.audit.record({ action: 'model.relink', outcome: 'success', entity: { type: 'model', id, name } });
      return ok(view);
    } catch (e) {
      if (e instanceof Abort) return err(e.error);
      throw e;
    }
  }

  // --------------------------------------------------------------------------------------------- impact (MOD-019)

  /**
   * previewModelImpact (R63): the proposed tree is checked like updateModel checks it (the caller's own checked uploads,
   * FILE-005; checking → 409 FILE_SCAN_PENDING) and its CSVs are read straight from the uploads, so the impact is known
   * before anything is saved or processed. Nothing is written or reserved.
   */
  async previewImpact(
    doc: ModelDocument,
    input: ImpactInput,
    principal: Principal,
  ): Promise<Result<{ quizzes: QuizImpact[]; chapters: ChapterAreaLinkLoss[] } & RelinkReport, AppError>> {
    if (this.quizQuestions === undefined || this.chapterLinks === undefined)
      throw new Error('previewModelImpact: the quizzes or chapters port is not provided');
    const drafts = await this.proposedTextures(doc, input.files, principal);
    if (!drafts.ok) return drafts;
    // MOD-030 / MOD-032: the same pairing model-processing will apply; a new area gets a placeholder id that no
    // question or link can name, so only what has no pair is reported as lost. PV-7 (MOD-031): with the manual mapping
    // the form will send, a mapped area keeps its id here too; an invalid entry is refused as updateModel refuses it.
    let n = 0;
    const areaMapping = input.areaMapping ?? [];
    const relink = relinkTextures(doc, drafts.value, { newId: () => `preview-${++n}`, areaMapping });
    if (relink.mappingErrors.length > 0) return err(mappingInvalid(relink.mappingErrors));
    const after = areasOf(relink);
    const before = areasOf(doc);
    const modelId = doc._id.toHexString();
    const [uses, links] = await Promise.all([
      this.quizQuestions.textureQuestionsUsing(modelId),
      this.chapterLinks.areaLinksLost(modelId, before, after),
    ]);
    const cap = <T>(list: readonly T[]) => list.slice(0, MAX_RELINK_ITEMS);
    return ok({
      quizzes: quizImpacts(uses, before, after),
      chapters: links
        .filter((l) => l.links > 0)
        .slice(0, MAX_IMPACT_ITEMS)
        .map((l) => ({ chapterId: l.chapterId, name: l.name, links: l.links })),
      relinked: cap(relink.report.relinked),
      removed: cap(relink.report.removed),
      added: cap(relink.report.added),
    });
  }

  /**
   * The textures of a proposed tree before ids (previewModelImpact, updateModel with areaMapping): the tree is checked
   * like updateModel checks it (the caller's own checked uploads, FILE-005; checking → 409 FILE_SCAN_PENDING) and its
   * CSVs are read straight from the uploads, at most MAX_PREVIEW_CSV_FILES distinct ones (DEVCR-V11-9 MAJOR-1).
   */
  private async proposedTextures(
    doc: ModelDocument,
    files: InputFileDesc,
    principal: Principal,
  ): Promise<Result<TextureDrafts, AppError>> {
    if (distinctCsvIds(files).length > MAX_PREVIEW_CSV_FILES)
      return err({
        code: 'VALIDATION_FAILED',
        errors: [{ pointer: '/files', code: 'CSV_FILE_COUNT', params: { max: MAX_PREVIEW_CSV_FILES } }],
      });
    const checked = await this.checkUploads(files, principal.sub, undefined, doc);
    if (!checked.ok) return checked;
    const db = this.mongo.db();
    const csv = await readCsvs(files, checked.value, (id) => readAll(db, new ObjectId(id)), new Set(doc.fileIds));
    if (!csv.ok) return csv;
    return ok(
      draftTextures(
        storedTree(files, checked.value),
        (id) => csv.value.get(id) ?? null,
        (id) => checked.value.get(id)?.fileName ?? null,
        replacedFiles(files),
      ),
    );
  }

  /** MOD-031: why `areaMapping` cannot apply to the replacement with `files` (null = it can). */
  private async mappingError(
    doc: ModelDocument,
    files: InputFileDesc | undefined,
    areaMapping: readonly AreaMapping[],
    principal: Principal,
  ): Promise<AppError | null> {
    if (files === undefined)
      return { code: 'VALIDATION_FAILED', errors: [{ pointer: '/areaMapping', code: 'AREA_MAPPING_INVALID' }] };
    const drafts = await this.proposedTextures(doc, files, principal);
    if (!drafts.ok) return drafts.error;
    const { mappingErrors } = relinkTextures(doc, drafts.value, { newId: randomUUID, areaMapping });
    return mappingErrors.length === 0 ? null : mappingInvalid(mappingErrors);
  }

  // ------------------------------------------------------------------------------------------------- processing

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
    const switched = await this.inTransaction(async (session) => {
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
      const stillOlder = oldIds.filter((id) => olderIds.has(id));
      const releasable = oldIds.filter((id) => !olderIds.has(id));
      // MOD-020 / MOD-026 (R64, R89): the old tree is kept when a quiz uses the model OR any attempt or result names
      // a file the switch would release (a quiz deleted before the replacement leaves its results). Decided in this
      // transaction on the switched document: the usage consumer writes the same document, so a concurrent
      // QuizModelsChanged conflicts with the switch and one of them retries. Without the `assessment` port the tree
      // is kept (fail closed, ports.ts): a file a result may show is never deleted on a guess.
      const usedByQuiz = (after.usage.quizzes ?? []).length > 0;
      const retain =
        oldIds.length > 0 && (usedByQuiz || (await this.namedBySnapshot(modelId, releasable, { db: ctx.db, session })));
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
        await uploads.updateMany(
          { _id: { $in: oldIds.map((i) => new ObjectId(i)) } },
          { $set: { modelId, state: 'retained' } },
          { session },
        );
      } else {
        if (stillOlder.length > 0)
          await uploads.updateMany(
            { _id: { $in: stillOlder.map((i) => new ObjectId(i)) } },
            { $set: { modelId, state: 'retained' } },
            { session },
          );
        if (releasable.length > 0)
          // MOD-008: otherwise the old tree is released (deleted only after the switch), the new one belongs to the
          // model.
          await uploads.updateMany(
            { _id: { $in: releasable.map((i) => new ObjectId(i)) } },
            { $set: { modelId: null, state: 'released', expiresAt: new Date(0) } },
            { session },
          );
      }
      // The worker's own pool (bulkhead): the outbox write goes through the session of that client.
      await new DomainEventPublisher(ctx.db).publish(session, {
        type: 'ModelChanged',
        version: 1,
        aggregate: { type: 'model', id: modelId },
        data: { modelId, name: after.name, state: after.state, version: after.version, ownerId: after.ownerId },
      });
      if (dropped !== undefined) await removePicture(ctx.db, session, dropped);
      await ctx.succeed(session, outcome);
      return { after, retain, releasable, dropped };
    }, ctx.client);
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

  /** MOD-026: whether an attempt or result names one of the files; true without the port (fail closed). */
  private async namedBySnapshot(modelId: string, fileIds: readonly string[], tx: SnapshotTransaction) {
    if (fileIds.length === 0) return false;
    return this.snapshots === undefined || this.snapshots.anySnapshotFile(modelId, fileIds, tx);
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
    await this.inTransaction(async (session) => {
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
    }, failed.client);
  }

  // ------------------------------------------------------------------------------------- publication and owner

  async setState(
    doc: ModelDocument,
    target: 'published' | 'draft',
    version: number,
  ): Promise<Result<ModelDocument, AppError>> {
    // The guard decided on `doc`: another version, even a newer one (an owner change), is not written on it.
    if (doc.version !== version) return err(await this.conflictOrMissing(doc._id));
    try {
      const result = await this.inTransaction(async (session) => {
        const current = await this.models().findOne({ _id: doc._id }, { session });
        if (current === null) throw new Abort({ code: 'NOT_FOUND' });
        if (current.version !== version)
          throw new Abort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
        if (current.state === target) return current; // idempotent, version unchanged (model.yaml publishModel)
        // Only a processed model with files can be published; one without files is "not processed yet" whatever its
        // state says (DEVCR R2-MINOR-1).
        if (target === 'published' && (current.processingState !== 'ready' || current.files === null))
          throw new Abort({ code: 'MODEL_PROCESSING' });
        const after = await this.models().findOneAndUpdate(
          {
            _id: doc._id,
            version,
            state: current.state,
            ...(target === 'published' ? { processingState: 'ready', files: { $ne: null } } : {}),
          },
          { $set: { state: target, updated: new Date() }, $inc: { version: 1 } },
          { session, returnDocument: 'after' },
        );
        if (after === null) throw new Abort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
        await this.publish(session, target === 'published' ? 'ModelPublished' : 'ModelUnpublished', after);
        return after;
      });
      this.audit.record({
        action: target === 'published' ? 'publish' : 'unpublish',
        outcome: 'success',
        entity: { type: 'model', id: result._id.toHexString(), name: result.name },
      });
      return ok(result);
    } catch (e) {
      if (e instanceof Abort) return err(e.error);
      throw e;
    }
  }

  /** #113, D6: only ownerId changes; the new owner must be a known teacher (R32, OwnerDirectory). */
  async changeOwner(doc: ModelDocument, ownerId: string, version: number): Promise<Result<ModelDocument, AppError>> {
    if (!(await this.owners.isTeacher(ownerId)))
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }] });
    try {
      const result = await this.inTransaction(async (session) => {
        const after = await this.models().findOneAndUpdate(
          { _id: doc._id, version },
          { $set: { ownerId, updated: new Date() }, $inc: { version: 1 } },
          { session, returnDocument: 'after' },
        );
        if (after === null) {
          const current = await this.models().findOne({ _id: doc._id }, { session });
          throw new Abort(
            current === null
              ? { code: 'NOT_FOUND' }
              : { code: 'VERSION_CONFLICT', params: { currentVersion: current.version } },
          );
        }
        await this.publish(session, 'ModelChanged', after);
        return after;
      });
      this.audit.record({
        action: 'owner-changed',
        outcome: 'success',
        entity: { type: 'model', id: result._id.toHexString(), name: result.name },
      });
      return ok(result);
    } catch (e) {
      if (e instanceof Abort) return err(e.error);
      throw e;
    }
  }

  private async conflictOrMissing(id: ObjectId): Promise<AppError> {
    const now = await this.models().findOne({ _id: id }, { projection: { version: 1 } });
    return now === null ? { code: 'NOT_FOUND' } : { code: 'VERSION_CONFLICT', params: { currentVersion: now.version } };
  }

  // ------------------------------------------------------------------------------------------------------- delete

  /**
   * MOD-010 / MOD-012 / R36 / W7-B: one conditional delete — the expected version AND no recorded usage — decided at the
   * write. The usage consumer writes the same model document in its transaction, so a concurrent chapter save and this
   * delete conflict and one of them retries: a model is never deleted while the projection records a use of it.
   */
  async delete(doc: ModelDocument, version: number): Promise<Result<void, AppError>> {
    // The guard decided on `doc`: another version, even a newer one (an owner change), is not deleted on it.
    if (doc.version !== version) return err(await this.conflictOrMissing(doc._id));
    let deleted: ModelDocument;
    let pictureIds: string[] = [];
    try {
      deleted = await this.inTransaction(async (session) => {
        const gone = await this.models().findOneAndDelete(
          { _id: doc._id, version: { $eq: version }, ...NOT_IN_USE },
          { session },
        );
        if (gone === null) {
          const current = await this.models().findOne({ _id: doc._id }, { session });
          if (current === null) throw new Abort({ code: 'NOT_FOUND' });
          if (current.version !== version)
            throw new Abort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
          throw new Abort({
            code: 'MODEL_IN_USE',
            // MOD-011: a chapter without a name is named by its id (the UI does that with name null).
            // MOD-010 (ADR 0006): quizzes from the same projection (QuizModelsChanged), named like chapters.
            params: {
              chapters: current.usage.chapters.map((c) => ({ id: c.id, name: c.name })),
              quizzes: (current.usage.quizzes ?? []).map((q) => ({ id: q.id, name: q.name })),
            },
          });
        }
        pictureIds = await removeModelPictures(this.mongo.db(), session, gone._id.toHexString());
        await this.publish(session, 'ModelDeleted', gone, gone.version + 1);
        // The files stay referenced by their uploads until deleted below; a crash here leaves uploads of a missing
        // model, which the cleanup removes (AS-06).
        return gone;
      });
    } catch (e) {
      if (e instanceof Abort) return err(e.error);
      throw e;
    }
    const id = deleted._id.toHexString();
    this.audit.record({ action: 'delete', outcome: 'success', entity: { type: 'model', id, name: deleted.name } });
    // The model's files and any upload reserved for it (a pending replacement, NIT 2).
    const reserved = await this.uploads()
      .find({ modelId: id }, { projection: { _id: 1 } })
      .toArray();
    // MOD-021: the older trees (MOD-020) go with the model; their uploads are reserved for it too (`retained`).
    const fileIds = [
      ...new Set([...deleted.fileIds, ...previousFileIds(deleted), ...reserved.map((u) => u._id.toHexString())]),
    ];
    await deletePictureFiles(this.mongo.db(), pictureIds);
    const failed = await deleteFiles(this.mongo.db(), fileIds);
    await this.uploads().deleteMany({ modelId: id, _id: { $nin: failed.map((f) => new ObjectId(f)) } });
    return ok(undefined);
  }

  // ------------------------------------------------------------------------------------------------- public API

  async publishedModels(ids: readonly string[]) {
    const unique = [...new Set(ids)];
    const oids = unique.map(toObjectId).filter((o): o is ObjectId => o !== null);
    const docs = await this.models()
      .find({ _id: { $in: oids }, state: 'published', files: { $ne: null } }, { projection: { name: 1, version: 1 } })
      .toArray();
    const byId = new Map(docs.map((d) => [d._id.toHexString(), d]));
    return unique
      .map((id) => byId.get(id))
      .filter((d): d is ModelDocument => d !== undefined)
      .map((d) => ({ id: d._id.toHexString(), name: d.name, version: d.version }));
  }

  async findIdsByName(q: string, limit: number): Promise<string[]> {
    const key = normalizeSearchText(q);
    if (key === '') return [];
    const docs = await this.models()
      .find({ nameKey: { $regex: literalRegex(key) } }, { projection: { _id: 1 } })
      .sort({ created: -1, _id: -1 })
      .limit(limit)
      .toArray();
    return docs.map((d) => d._id.toHexString());
  }

  /** `ModelsPublicApi.getPictureIds`: the pictures of the models among `ids` that `filter` lets the reader see. */
  async pictureIds(ids: readonly string[], filter: PendingFilter): Promise<Map<string, string>> {
    const oids = [...new Set(ids)].map(toObjectId).filter((o): o is ObjectId => o !== null);
    const access = this.accessFilter(filter);
    if (oids.length === 0 || access === null) return new Map();
    const docs = await this.models()
      .find({ $and: [access, { _id: { $in: oids } }] }, { projection: { picture: 1 } })
      .toArray();
    return new Map(docs.flatMap((d) => (d.picture ? [[d._id.toHexString(), d.picture.id] as const] : [])));
  }

  async names(ids: readonly string[]): Promise<Map<string, string>> {
    const oids = [...new Set(ids)].map(toObjectId).filter((o): o is ObjectId => o !== null);
    const docs = await this.models()
      .find({ _id: { $in: oids } }, { projection: { name: 1 } })
      .toArray();
    return new Map(docs.map((d) => [d._id.toHexString(), d.name]));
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

/** Ends a transaction with an expected failure (no retry, the Result carries it). */
class Abort extends Error {
  constructor(readonly error: AppError) {
    super(error.code);
    this.name = 'Abort';
  }
}
