import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type Db, type Filter, type MongoClient } from 'mongodb';
import {
  AuditLog,
  DomainEventPublisher,
  err,
  KIT_AUDIT,
  KIT_MONGO,
  ok,
  type AppError,
  type PendingFilter,
  type Principal,
  type ProblemFieldError,
  type Result,
  noteIdempotentWrite,
  TransactionAbort,
  withTransaction,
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
import { OperationsService, type OperationView } from '../operations';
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
  type PendingPicture,
  type PictureInput,
  type PictureSource,
  type ImpactInput,
  type ModelUpdate,
  type UploadDocument,
} from './model';
import { MAX_IMPACT_ITEMS, quizImpacts, type QuizImpact } from './impact';
import { distinctCsvIds, MAX_PREVIEW_CSV_FILES, readCsvs, storedTree } from './tree-files';
import { OwnerDirectory } from './options';
import { deletePictureFiles, removeModelPictures, removePicture, takePicture } from './pictures/picture-store';
import { ModelChapterAreaLinks, ModelQuizQuestions, type ChapterAreaLinkLoss } from './ports';
import type { ProcessingPayload } from './model-processor';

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

/**
 * The `models` module's core: models as drafts or published (#46), created from checked uploads (R30), processed by the
 * `model-processing` operation (ModelProcessor: MOD-002, FILE-010 on the server), versioned (MOD-018, R36), deleted only when unused
 * (MOD-010, decided at the write against the usage projection, R27 / W7-B).
 */
@Injectable()
export class ModelsService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly events: DomainEventPublisher,
    private readonly operations: OperationsService,
    private readonly owners: OwnerDirectory,
    private readonly users: UsersPublicApi,
    // Ports of `quizzes` and `chapters` (ports.ts): optional so a test may build ModelsModule alone; the preview
    // refuses without them instead of reporting "no impact".
    @Optional() @Inject(ModelQuizQuestions) private readonly quizQuestions?: ModelQuizQuestions,
    @Optional() @Inject(ModelChapterAreaLinks) private readonly chapterLinks?: ModelChapterAreaLinks,
  ) {}

  models(db: Db = this.mongo.db()): Collection<ModelDocument> {
    return db.collection<ModelDocument>(MODELS_COLLECTION);
  }

  private uploads(db: Db = this.mongo.db()): Collection<UploadDocument> {
    return db.collection<UploadDocument>(UPLOADS_COLLECTION);
  }

  private publish(session: ClientSession, type: ModelEventType, doc: ModelDocument, version = doc.version) {
    const id = doc._id.toHexString();
    const event = { version: 1, aggregate: { type: 'model', id } } as const;
    const data = { modelId: id, name: doc.name, version };
    return this.events.publish(
      session,
      type === 'ModelChanged'
        ? { ...event, type, data: { ...data, state: doc.state, ownerId: doc.ownerId } }
        : { ...event, type, data },
    );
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
   * UPLOAD_UNKNOWN. Throws TransactionAbort, so the whole save is rolled back.
   */
  private async takeUploadedPicture(
    session: ClientSession,
    input: PictureInput,
    owner: string,
    modelId: string,
  ): Promise<PendingPicture> {
    const taken = await takePicture(this.mongo.db(), session, input.pictureId, owner, modelId);
    if (taken === null)
      throw new TransactionAbort({
        code: 'VALIDATION_FAILED',
        errors: [{ pointer: '/picture/pictureId', code: 'UPLOAD_UNKNOWN' }],
      });
    return { ...taken, view: input.view };
  }

  /**
   * MOD-041: a picture saved without `files` names what it was drawn from, and that must still be the model's: the
   * processing switches the files without a new version. With `files` the version and the tree cover it. Throws
   * TransactionAbort.
   */
  private checkPictureSource(source: PictureSource | undefined, current: ModelDocument): void {
    if (source === undefined)
      throw new TransactionAbort({
        code: 'VALIDATION_FAILED',
        errors: [{ pointer: '/picture/source', code: 'REQUIRED' }],
      });
    const mainTextureFileId = current.mainTexture?.textureFileId ?? null;
    if (source.modelFileId !== current.files?.id || source.mainTextureFileId !== mainTextureFileId)
      throw new TransactionAbort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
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
      const view = await withTransaction(this.mongo, async (session) => {
        const reserved = await this.reserveUploads(input.files, principal.sub, id.toHexString(), session);
        if (!reserved.ok) throw new TransactionAbort(reserved.error);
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
      if (e instanceof TransactionAbort) return err(e.appError);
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
      const view = await withTransaction(this.mongo, async (session) => {
        replaced = undefined;
        const current = await this.models().findOne({ _id: doc._id }, { session });
        if (current === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
        if (current.version !== input.version)
          throw new TransactionAbort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
        // A replacement waits for the running processing; a model whose processing failed may get new files.
        if (input.files !== undefined && current.pending !== null)
          throw new TransactionAbort({ code: 'MODEL_PROCESSING' });
        // MOD-041: a picture alone is a picture of the current files, so there must be some and none on their way.
        if (input.files === undefined && input.picture !== undefined)
          if (current.pending !== null || current.files === null)
            throw new TransactionAbort({ code: 'MODEL_PROCESSING' });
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
          if (!reserved.ok) throw new TransactionAbort(reserved.error);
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
          throw new TransactionAbort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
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
      if (e instanceof TransactionAbort) return err(e.appError);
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

  // ------------------------------------------------------------------------------------- publication and owner

  async setState(
    doc: ModelDocument,
    target: 'published' | 'draft',
    version: number,
  ): Promise<Result<ModelDocument, AppError>> {
    // The guard decided on `doc`: another version, even a newer one (an owner change), is not written on it.
    if (doc.version !== version) return err(await this.conflictOrMissing(doc._id));
    try {
      const result = await withTransaction(this.mongo, async (session) => {
        const current = await this.models().findOne({ _id: doc._id }, { session });
        if (current === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
        if (current.version !== version)
          throw new TransactionAbort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
        if (current.state === target) return current; // idempotent, version unchanged (model.yaml publishModel)
        // Only a processed model with files can be published; one without files is "not processed yet" whatever its
        // state says (DEVCR R2-MINOR-1).
        if (target === 'published' && (current.processingState !== 'ready' || current.files === null))
          throw new TransactionAbort({ code: 'MODEL_PROCESSING' });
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
        if (after === null)
          throw new TransactionAbort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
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
      if (e instanceof TransactionAbort) return err(e.appError);
      throw e;
    }
  }

  /** #113, D6: only ownerId changes; the new owner must be a known teacher (R32, OwnerDirectory). */
  async changeOwner(doc: ModelDocument, ownerId: string, version: number): Promise<Result<ModelDocument, AppError>> {
    if (!(await this.owners.isTeacher(ownerId)))
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }] });
    try {
      const result = await withTransaction(this.mongo, async (session) => {
        const after = await this.models().findOneAndUpdate(
          { _id: doc._id, version },
          { $set: { ownerId, updated: new Date() }, $inc: { version: 1 } },
          { session, returnDocument: 'after' },
        );
        if (after === null) {
          const current = await this.models().findOne({ _id: doc._id }, { session });
          throw new TransactionAbort(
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
      if (e instanceof TransactionAbort) return err(e.appError);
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
      deleted = await withTransaction(this.mongo, async (session) => {
        const gone = await this.models().findOneAndDelete(
          { _id: doc._id, version: { $eq: version }, ...NOT_IN_USE },
          { session },
        );
        if (gone === null) {
          const current = await this.models().findOne({ _id: doc._id }, { session });
          if (current === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
          if (current.version !== version)
            throw new TransactionAbort({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
          throw new TransactionAbort({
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
      if (e instanceof TransactionAbort) return err(e.appError);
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
