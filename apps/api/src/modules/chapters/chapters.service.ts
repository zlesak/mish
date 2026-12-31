import { Inject, Injectable } from '@nestjs/common';
import {
  BSON,
  ObjectId,
  type ClientSession,
  type Collection,
  type Db,
  type Filter,
  type MongoClient,
  type Sort,
} from 'mongodb';
import { areaExists, checkChapter, normalizeSearchText, type ChapterContent } from '@mish/content';
import {
  decide,
  DomainEventPublisher,
  type EventInput,
  err,
  KIT_AUDIT,
  KIT_MATRIX,
  KIT_MONGO,
  ok,
  type AppError,
  type AuditLog,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type Result,
  noteIdempotentWrite,
} from '@mish/service-kit';
import type { EventData, EventType } from '../../shared/events';
import {
  chapterFacts,
  filterNeedsGroups,
  grantActive,
  readFilter,
  type AccessCheck,
  type ChapterAccessFields,
} from './access';
import {
  CHAPTERS_COLLECTION,
  GROUP_GUARD_TTL_MS,
  GROUP_GUARDS_COLLECTION,
  type GroupGuardDocument,
  CONTENT_WRITE_BSON_BUDGET,
  LIST_PROJECTION,
  OTHER_WRITE_BSON_BUDGET,
  MAX_ACCESS_GRANTS,
  MAX_COLLABORATORS,
  toQuickView,
  toView,
  type AccessGrantDocument,
  type AccessGrantInput,
  type AccessGrantView,
  type PublishAccess,
  type ChapterCollaborator,
  type ChapterDocument,
  type ChapterInput,
  type CollaboratorRight,
  type ChapterView,
  type ListQuery,
  type OwnerChange,
  type QuickChapterView,
} from './chapter';
import { ModelsPublicApi } from '../models';
import { UsersPublicApi } from '../users';
import { ChapterTextSearch, GroupDirectory, OwnerDirectory } from './ports';
import { ImagesService, type ImageActor } from './images';
import { literalRegex } from '../../shared/query-text';
import { withModelPictures } from './model-pictures';
import { deleteReadingOfChapter } from './reading/reading';
import { forgetGroupInCourses, reconcileChapter } from './course-grants';
import { storeChapterIssues } from './chapter-issues';
import {
  findingErrors,
  loadAreas,
  prepareChapter,
  shownModels,
  toContentFindings,
  type PreparedChapter,
} from './validate';
import { blockIdsInHistory, deleteVersionsOfChapter, findVersion, recordVersion } from './versions/versions';

/** Where a job (the Moodle import) writes: the worker's own pool and its lease fence (W7). */
export interface ImportWorker {
  readonly client: MongoClient;
  readonly db: Db;
  fence(session: ClientSession): Promise<void>;
  /** The import's operation succeeds in the transaction that writes the chapter (#566). */
  succeed(session: ClientSession): Promise<void>;
}

/** Where a write goes: the app's pool, or a job's own pool fenced by its lease (ImportWorker). */
interface Store {
  readonly client: MongoClient;
  readonly db: Db;
  readonly collection: Collection<ChapterDocument>;
  readonly events: DomainEventPublisher;
  readonly fence?: (session: ClientSession) => Promise<void>;
}

/** A save into an existing chapter decided again on the chapter read in the save's transaction (PV-12, S9). */
export type WriteCheck = (doc: ChapterDocument) => AppError | null;

/**
 * The write of a collaborator change after its read (ADR 0010, CRS-037): the new list, then the chapter's inherited
 * grants recomputed for its owner and collaborators (`reconcileChapter` writes `courseSync`, so a concurrent course
 * event or owner change conflicts with this transaction, T-B9-11). Exported for the deterministic race tests, which
 * interleave exactly these steps. Null when the chapter is gone.
 */
export async function writeCollaborators(
  db: Db,
  id: string,
  list: ChapterCollaborator[],
  session: ClientSession,
): Promise<ChapterDocument | null> {
  const written = await db
    .collection<ChapterDocument>(CHAPTERS_COLLECTION)
    .findOneAndUpdate({ _id: id }, { $set: { collaborators: list } }, { session, returnDocument: 'after' });
  if (written !== null) await reconcileChapter(db, written, session);
  return written;
}

/** Thrown inside a transaction to abort it with an expected failure. */
class Abort extends Error {
  constructor(readonly appError: AppError) {
    super(appError.code);
  }
}

const EVENT_VERSION = 1;

/**
 * `listChapters?shareable=true` (SRC-026, ADR 0010 R101), decided by the controller from the matrix: `all` = no
 * narrowing (the admin adds any chapter), `mine` = the caller's own and shared chapters (a teacher), `none` = nothing
 * (a student).
 */
export type Shareable = 'all' | 'mine' | 'none';

/** A collaborator as the owner and the admin see them (CRS-034): `sub`, name, login and right, nothing else (S7). */
export interface ChapterCollaboratorView {
  readonly userId: string;
  readonly name: string | null;
  readonly login: string | null;
  readonly right: CollaboratorRight;
}

export interface ChapterPublication {
  readonly chapter: ChapterView;
  readonly warnings: ReturnType<typeof toContentFindings>;
}

/**
 * The chapters module's core (#25, #47, ADR 0003, ADR 0005 R25/R35/R36). Every write is one transaction: the data, a
 * conditional write on `version` (F18, CH-023; 409 VERSION_CONFLICT with currentVersion) and its domain events in the
 * outbox (AS-03, docs/events.md), so a rolled-back write leaves no event behind. Authorization happened in the guard
 * (matrix); the domain rules come here, after it (AUTH-021).
 */
@Injectable()
export class ChaptersService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly events: DomainEventPublisher,
    private readonly models: ModelsPublicApi,
    private readonly owners: OwnerDirectory,
    private readonly search: ChapterTextSearch,
    private readonly users: UsersPublicApi,
    private readonly groups: GroupDirectory,
    private readonly images: ImagesService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  get collection(): Collection<ChapterDocument> {
    return this.mongo.db().collection<ChapterDocument>(CHAPTERS_COLLECTION);
  }

  /** A job writes through the worker's own pool (bulkhead, AS-02), fenced by its lease; a request through the app's. */
  private store(worker?: ImportWorker): Store {
    if (worker === undefined)
      return { client: this.mongo, db: this.mongo.db(), collection: this.collection, events: this.events };
    return {
      client: worker.client,
      db: worker.db,
      collection: worker.db.collection<ChapterDocument>(CHAPTERS_COLLECTION),
      events: new DomainEventPublisher(worker.db),
      fence: (session) => worker.fence(session),
    };
  }

  get guards(): Collection<GroupGuardDocument> {
    return this.mongo.db().collection<GroupGuardDocument>(GROUP_GUARDS_COLLECTION);
  }

  get(id: string): Promise<ChapterDocument | null> {
    return this.collection.findOne({ _id: id });
  }

  // ------------------------------------------------------------------------------------------------------- reading

  /**
   * listChapters: the access filter from the matrix (CRS-001/002, R35, D7) is part of the query, so inaccessible
   * chapters are left out of the elements *and* of `total` (#91 F34); no 403.
   */
  async list(
    query: ListQuery,
    filter: PendingFilter,
    principal: Principal,
    shareable: Shareable = 'all',
  ): Promise<{ total: number; page: number; elements: QuickChapterView[] }> {
    const empty = { total: 0, page: query.page, elements: [] };
    if (shareable === 'none') return empty;
    // CRS-016: the caller's groups on this request (S6), only when the access filter can depend on them.
    const groupIds = filterNeedsGroups(filter) ? await this.groups.groupIdsOf(principal.sub) : [];
    const access = readFilter(filter, principal, groupIds, new Date());
    if (access === null) return empty;
    const and: Filter<ChapterDocument>[] = [access];
    // SRC-026 (R101): the course editor's picker – the caller's own chapters and the ones shared with her.
    if (shareable === 'mine')
      and.push({ $or: [{ ownerId: principal.sub }, { 'collaborators.userId': principal.sub }] });
    // `name` and `searchText` both given = both apply (AND), neither silently wins (DEVCR-M2-5 NIT4).
    // SRC-008: every name is matched on its stored folded key, the typed text folded the same way and then escaped.
    const name = normalizeSearchText(query.name ?? '');
    if (name) and.push({ nameKey: { $regex: literalRegex(name) } });
    // SRC-007, R26: `searchText` = the name contains it (here, at once) OR the indexed text contains every word of it
    // (the `search` projection, after its consumer ran, AS-05). The ids come without authorization; the access filter
    // above and the other filters still apply to them.
    const searchText = query.searchText?.trim();
    const searchKey = normalizeSearchText(searchText ?? '');
    if (searchText && searchKey) {
      const ids = await this.search.matchChapterIds(searchText);
      and.push({ $or: [{ nameKey: { $regex: literalRegex(searchKey) } }, { _id: { $in: [...ids] } }] });
    }
    if (query.creatorId !== undefined) and.push({ creatorId: { $in: query.creatorId } });
    const creatorName = normalizeSearchText(query.creatorName ?? '');
    if (creatorName) and.push({ creatorNameKey: { $regex: literalRegex(creatorName) } });
    if (query.ownerId !== undefined) and.push({ ownerId: query.ownerId });
    if (query.state !== undefined) and.push({ state: query.state });
    if (query.modelId !== undefined) and.push({ modelIds: { $in: query.modelId } });
    // CH-039 (PV-8): the stored projection; the caller's filter is then chapter.list-issues' alone (the controller).
    if (query.hasIssues === true) and.push({ issueCount: { $gt: 0 } });
    if (query.modelName !== undefined && normalizeSearchText(query.modelName)) {
      const ids = await this.models.findModelIdsByName(query.modelName.trim());
      if (ids.length === 0) return empty;
      and.push({ modelIds: { $in: [...ids] } });
    }
    const range = (from?: string, to?: string) => ({
      ...(from === undefined ? {} : { $gte: new Date(from) }),
      ...(to === undefined ? {} : { $lte: new Date(to) }),
    });
    if (query.createdFrom !== undefined || query.createdTo !== undefined) {
      and.push({ created: range(query.createdFrom, query.createdTo) });
    }
    if (query.updatedFrom !== undefined || query.updatedTo !== undefined) {
      and.push({ updated: range(query.updatedFrom, query.updatedTo) });
    }
    const where: Filter<ChapterDocument> = and.length === 1 ? and[0]! : { $and: and };
    const dir = query.sortDir === 'asc' ? 1 : -1;
    const field =
      query.sortBy === 'name' ? 'nameKey' : query.sortBy === 'creatorName' ? 'creatorNameKey' : query.sortBy;
    const sort: Sort = { [field]: dir, _id: dir };
    const [docs, total] = await Promise.all([
      this.collection
        .find(where, { projection: LIST_PROJECTION })
        .sort(sort)
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.collection.countDocuments(where),
    ]);
    const view = (d: ChapterDocument) =>
      query.hasIssues === true
        ? { ...toQuickView(d, principal), issueCount: d.issueCount ?? 0 }
        : toQuickView(d, principal);
    const elements = await withModelPictures(this.models, principal, docs.map(view));
    return { total, page: query.page, elements };
  }

  // -------------------------------------------------------------------------------------------------------- writes

  /** createChapter (CH-006: server id, author = caller, draft, version 1). Events ChapterCreated + ChapterModelsChanged. */
  create(input: ChapterInput, principal: Principal): Promise<Result<ChapterDocument, AppError>> {
    return this.insert(input, { sub: principal.sub, principal }, new ObjectId().toHexString());
  }

  /**
   * The Moodle import's write (M2-11): the same rules and events as createChapter, the id fixed when the import
   * started and the write fenced by the operation's lease, so a retried or stale job cannot create a second chapter.
   * The chapter and the operation's success commit together, so no run finds its chapter already written (#566).
   */
  createImported(
    input: ChapterInput,
    target: { id: string; ownerId: string; worker: ImportWorker },
  ): Promise<Result<ChapterDocument, AppError>> {
    return this.insert(input, { sub: target.ownerId }, target.id, target.worker);
  }

  private async insert(
    input: ChapterInput,
    actor: ImageActor,
    id: string,
    worker?: ImportWorker,
  ): Promise<Result<ChapterDocument, AppError>> {
    const ownerId = actor.sub;
    const prepared = await prepareChapter(input, this.models);
    if (!prepared.ok) return prepared;
    // CH-033, R58: image blocks by id the saver may use; a data URL is refused (422), never converted.
    const images = await this.images.resolveContent(prepared.value.content, actor, id);
    if (!images.ok) return images;
    const now = new Date();
    const creatorName = await this.users.displayName(ownerId);
    const doc: ChapterDocument = {
      _id: id,
      ...stored({ ...prepared.value, content: images.value.content }),
      state: 'draft',
      ownerId,
      creatorId: ownerId,
      // R32: the creator's display name from the known users. The users interceptor records the caller before this
      // handler runs, so a verified request is known; if that write failed the name stays null (never a guess).
      // Existing documents are not backfilled (pre-release data).
      creatorName,
      creatorNameKey: normalizeSearchText(creatorName ?? ''),
      created: now,
      updated: now,
      version: 1,
      accessGrants: [],
      savedBy: ownerId,
      savedAt: now,
    };
    if (BSON.calculateObjectSize(doc) > CONTENT_WRITE_BSON_BUDGET) return err(DOCUMENT_TOO_LARGE);
    // A job writes through the worker's own pool (bulkhead, AS-02), fenced by its lease; a request through the app's.
    const client = worker?.client ?? this.mongo;
    const collection = worker ? worker.db.collection<ChapterDocument>(CHAPTERS_COLLECTION) : this.collection;
    const events = worker ? new DomainEventPublisher(worker.db) : this.events;
    try {
      await this.transaction(async (session) => {
        if (worker) await worker.fence(session);
        await collection.insertOne(doc, { session });
        await noteIdempotentWrite(session, { id: id });
        await storeChapterIssues(worker?.db ?? this.mongo.db(), this.models, session, doc); // CH-039 (PV-8)
        // FILE-027: the images this chapter uses, in the same transaction.
        const unlinked = await this.images.link(worker?.db ?? this.mongo.db(), session, id, images.value.imageIds);
        if (unlinked !== null) throw new Abort(unlinked);
        await this.emit(session, 'ChapterCreated', doc, changeData(doc), events);
        await this.emit(session, 'ChapterModelsChanged', doc, modelsData(doc), events);
        await worker?.succeed(session);
      }, client);
    } catch (e) {
      if (e instanceof Abort) return err(e.appError);
      if (isTooLarge(e)) return err(DOCUMENT_TOO_LARGE);
      throw e;
    }
    this.audited('create', doc);
    return ok(doc);
  }

  /**
   * updateChapter: CH-007 (author, owner, created unchanged), content checked and sanitized as on create; a published
   * chapter stays published and its models are checked as on publishing (MODEL_NOT_PUBLISHED).
   */
  async update(
    current: ChapterDocument,
    input: ChapterInput & { version: number },
    principal: Principal,
    restore?: { readonly imageIds: ReadonlySet<string> },
  ): Promise<Result<ChapterView, AppError>> {
    const operationId = restore ? 'restoreChapterVersion' : 'updateChapter';
    const action = restore ? 'chapter.restore' : 'update';
    const check = this.contentCheck(operationId, principal);
    const result = await this.save(current, input, { sub: principal.sub, principal }, { restore, check });
    if (!result.ok) {
      if (result.error.code === 'NOT_PERMITTED') {
        this.audit.record({
          action,
          outcome: 'denied',
          reason: 'NOT_PERMITTED: the right to edit changed before the save was written (T-B7-15)',
          permissions: this.matrix.operations.get(operationId) ?? [],
          entity: { type: 'chapter', id: current._id, name: current.name },
        });
      }
      return result;
    }
    // AUD-001 with the action that allowed the save (a co-author's chapter.edit-collaborator, R106); `savedBy` on the
    // chapter and in its history names who saved (CH-048).
    const by = decide(this.matrix, this.actionsOf(operationId), principal, this.factsOf(result.value, principal));
    this.audited(action, result.value, undefined, by.ok ? by.value.matched : undefined);
    return ok(toView(result.value));
  }

  private actionsOf(operationId: string): readonly string[] {
    const actions = this.matrix.operations.get(operationId);
    if (actions === undefined) throw new Error(`operation ${operationId} is not in the permission matrix`);
    return actions;
  }

  private factsOf(doc: ChapterDocument, principal: Principal) {
    return chapterFacts(doc, principal, [], new Date());
  }

  /**
   * T-B7-15 (ADR 0010 R106, as the Moodle import's S9 and the collaborators' T-B9-10): the guard decided the content
   * write on the chapter the loader read; a co-author's right is not versioned (taking it away does not change the
   * chapter's `version`), so the operation's actions are decided again on the chapter the save's transaction reads –
   * a right revoked between the guard and the write is NOT_PERMITTED, before the version is compared.
   */
  private contentCheck(operationId: string, principal: Principal): WriteCheck {
    const actions = this.actionsOf(operationId);
    return (doc) =>
      decide(this.matrix, actions, principal, this.factsOf(doc, principal)).ok ? null : { code: 'NOT_PERMITTED' };
  }

  /**
   * The Moodle import into an existing chapter (PV-12, R93, CH-040): an updateChapter save of what `compose` makes of
   * the chapter (the same rules: prepareChapter, CH-*, CONTENT_INVALID, MODEL_NOT_PUBLISHED for a published chapter;
   * the history, events and audit of a save), over the version the import started with, written by the job through
   * its own pool and fenced by its lease (W7). `check` is the permission of the one who started it, decided on the
   * chapter as it is now and again on the chapter read in the save's transaction (S9): it comes before the version,
   * so a chapter whose owner changed meanwhile fails NOT_PERMITTED, not VERSION_CONFLICT.
   */
  async updateImported(
    target: { id: string; version: number; actorId: string; worker: ImportWorker; check: WriteCheck },
    compose: (current: ChapterDocument, historyIds: ReadonlySet<string>) => ChapterInput,
  ): Promise<Result<ChapterDocument, AppError>> {
    const store = this.store(target.worker);
    const current = await store.collection.findOne({ _id: target.id });
    if (current === null) return err({ code: 'NOT_FOUND' });
    const refused = target.check(current);
    if (refused !== null) return err(refused);
    if (current.version !== target.version) {
      return err({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
    }
    const result = await this.save(
      current,
      // #388: the history grows only with a save; one after this read fails the save's version check. The trim to 20
      // versions and the expiry only remove versions, which is harmless (a removed version cannot be restored).
      { ...compose(current, await blockIdsInHistory(store.db, current._id)), version: target.version },
      { sub: target.actorId },
      { worker: target.worker, check: target.check },
    );
    // AUD-001 like updateChapter; a job has no request context, so the user is named.
    if (result.ok) this.audited('update', result.value, target.actorId);
    return result;
  }

  /** The save of updateChapter, restoreChapterVersion and the import into an existing chapter. */
  private async save(
    current: ChapterDocument,
    input: ChapterInput & { version: number },
    actor: ImageActor,
    options: {
      readonly restore?: { readonly imageIds: ReadonlySet<string> } | undefined;
      readonly worker?: ImportWorker;
      readonly check?: WriteCheck;
    } = {},
  ): Promise<Result<ChapterDocument, AppError>> {
    const prepared = await prepareChapter(input, this.models);
    if (!prepared.ok) return prepared;
    // CH-033, R58: as on create; images already in this chapter stay usable (and, for a restore, those of its history,
    // CH-045).
    const images = await this.images.resolveContent(
      prepared.value.content,
      actor,
      current._id,
      options.restore?.imageIds,
    );
    if (!images.ok) return images;
    const content = images.value.content;
    const store = this.store(options.worker);
    return this.write(
      current._id,
      input.version,
      async (session, before) => {
        // Decided on the state read in the transaction: a chapter published meanwhile is checked too.
        if (before.state === 'published') {
          const published = await this.requirePublished(prepared.value.modelIds);
          if (!published.ok) throw new Abort(published.error);
        }
        const after = await this.conditionalSet(
          session,
          before,
          { ...stored({ ...prepared.value, content }), savedBy: actor.sub, savedAt: new Date() },
          [],
          store.collection,
        );
        await storeChapterIssues(store.db, this.models, session, after); // CH-039 (PV-8)
        const unlinked = await this.images.link(store.db, session, after._id, images.value.imageIds);
        if (unlinked !== null) throw new Abort(unlinked);
        await this.emit(session, 'ChapterUpdated', after, updatedData(after), store.events);
        if (before.name !== after.name || !sameIds(before.modelIds, after.modelIds)) {
          await this.emit(session, 'ChapterModelsChanged', after, modelsData(after), store.events);
        }
        return after;
      },
      { history: true, worker: options.worker, check: options.check },
    );
  }

  /**
   * restoreChapterVersion (PV-13, CH-043, R92): a save of the version's name and content through updateChapter's own
   * rules (prepareChapter: CH-*, CONTENT_INVALID; MODEL_NOT_PUBLISHED for a published chapter), over the version the
   * user saw (`expected`, 409 otherwise). State, description, main model and grants stay; a subchapter model stays
   * for each heading the restored content still has (CH-015 refuses the others). The replaced state goes to the
   * history like any save; audited as `chapter.restore` (AUD-011). A version not in the history (never, trimmed,
   * expired, the current one) is 404.
   */
  async restore(
    current: ChapterDocument,
    versionNumber: number,
    expected: number,
    principal: Principal,
  ): Promise<Result<ChapterView, AppError>> {
    // DEVCR NIT-1: description, models and grants below come from `current` (read before the transaction); a restore over
    // any other version is refused here already, so they are never older than the version the transaction checks.
    if (current.version !== expected) {
      return err({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
    }
    const old = await findVersion(this.mongo.db(), current._id, versionNumber);
    if (old === null) return err({ code: 'NOT_FOUND' });
    const headings = new Set(
      old.content.blocks.filter((b) => b.type === 'header' && b.data.level === 1).map((b) => b.id),
    );
    const subchapterModels = current.subchapterModels.filter((s) => headings.has(s.headingBlockId));
    // CH-052: a main area stays where the version has its heading and the model shown there still has the area.
    // A Map: a heading id may be the name of an object member (`constructor`).
    const own = new Map(subchapterModels.map((s) => [s.headingBlockId, s.modelId]));
    const placed = (current.mainAreas ?? [])
      .filter(({ headingBlockId }) => headingBlockId === null || headings.has(headingBlockId))
      .map((area) => ({ area, modelId: own.get(area.headingBlockId ?? '') ?? current.mainModelId }));
    const { areas } = await loadAreas(this.models, [...new Set(placed.map((p) => p.modelId))]);
    const mainAreas = placed
      .filter(({ area, modelId }) => areaExists(areas, { ...area, modelId }))
      .map(({ area }) => area);
    return this.update(
      current,
      {
        name: old.name,
        description: current.description,
        content: old.content,
        mainModelId: current.mainModelId,
        subchapterModels,
        mainAreas,
        version: expected,
      },
      principal,
      { imageIds: new Set(old.imageIds) },
    );
  }

  /**
   * publishChapter (#47): content check (errors → CONTENT_INVALID, warnings returned for the dialog), every model of the
   * chapter published (MODEL_NOT_PUBLISHED with names), then draft → published and the grant "all signed-in users" if
   * the chapter has none (D5, CRS-013). An already published chapter stays as it is.
   *
   * #248, CRS-023: with `access.audience = 'selected'` the chosen groups and students get their grants instead, in the
   * same conditional update that publishes (one document write: there is no moment where the chapter is published
   * with the automatic grant or without the chosen ones). Groups are checked as in createGrant (CRS-019) and their
   * guard documents are written in this transaction (CRS-020); a direct "all signed-in" grant already on the chapter
   * refuses the choice (409 ACCESS_ALL_EXISTS: nothing is deleted silently).
   */
  async publish(
    current: ChapterDocument,
    version: number,
    principal: Principal,
    access?: PublishAccess,
  ): Promise<Result<ChapterPublication, AppError>> {
    // The checks below run on `current` (the loader's read); the transaction publishes only that same version, so a
    // chapter changed in between (even to the version the client sends) is never published unchecked (DEVCR-M2-5
    // MINOR-1).
    if (current.version !== version) {
      return err({ code: 'VERSION_CONFLICT', params: { currentVersion: current.version } });
    }
    const { areas, missing } = await loadAreas(this.models, current.modelIds);
    const findings = checkChapter(current.content, {
      title: current.name,
      areas,
      ...shownModels(current),
    });
    const errors = findings.filter((f) => f.severity === 'error');
    if (errors.length > 0)
      return err({ code: 'CONTENT_INVALID', errors: findingErrors(current.content, errors, current.mainAreas) });
    const published = await this.requirePublished(current.modelIds, missing);
    if (!published.ok) return published;
    const warnings = toContentFindings(findings.filter((f) => f.severity === 'warning'));
    let chosen: AccessGrantDocument[] | null = null;
    const selected = access?.audience === 'selected';
    // CRS-023 (DEVCR MAJOR-1): a choice of readers for an already published chapter is refused, never ignored (its
    // readers change in the access panel). The loaded state is the one written: the write is conditional on this
    // version and every state change raises it.
    if (selected && current.state === 'published') return err(refusedChoice(current));
    if (access?.audience === 'selected') {
      const prepared = await this.chosenGrants(access, principal);
      if (!prepared.ok) return prepared;
      chosen = prepared.value;
    }

    let changed = false;
    const result = await this.write(current._id, version, async (session, before) => {
      if (before.state === 'published') return before;
      changed = true;
      const hasAll = before.accessGrants.some(
        (g) => g.origin.type === 'direct' && g.target.type === 'all-authenticated',
      );
      let grants: AccessGrantDocument[];
      if (chosen === null) {
        grants = hasAll ? [] : [allAuthenticatedGrant(before.ownerId ?? before.creatorId)];
      } else {
        if (hasAll) throw new Abort({ code: 'ACCESS_ALL_EXISTS' });
        await this.guardGroups(session, chosen, access);
        grants = chosen;
      }
      if (before.accessGrants.length + grants.length > MAX_ACCESS_GRANTS) throw new Abort(grantLimit());
      const after = await this.conditionalSet(session, before, { state: 'published' }, grants);
      await this.emit(session, 'ChapterUpdated', after, updatedData(after));
      await this.emit(session, 'ChapterPublished', after, {
        chapterId: after._id,
        name: after.name,
        version: after.version,
      });
      await this.emit(session, 'ChapterModelsChanged', after, modelsData(after));
      return after;
    });
    if (!result.ok) return result;
    if (changed) {
      this.audited('publish', result.value);
      for (const grant of chosen ?? [])
        this.audit.record({ action: 'create', outcome: 'success', entity: { type: 'access-grant', id: grant.id } });
    }
    return ok({ chapter: toView(result.value), warnings });
  }

  /**
   * CRS-023: the grants of a `selected` choice, validated before the transaction as createGrant validates one grant:
   * a group the caller may grant (own; an admin: any, CRS-019) else GROUP_NOT_FOUND at its pointer, to after from.
   * A target named twice is granted once.
   */
  private async chosenGrants(
    access: Extract<PublishAccess, { audience: 'selected' }>,
    principal: Principal,
  ): Promise<Result<AccessGrantDocument[], AppError>> {
    const errors: { pointer: string; code: string }[] = [];
    const validFrom = access.validFrom ? new Date(access.validFrom) : null;
    const validTo = access.validTo ? new Date(access.validTo) : null;
    const seen = new Set<string>();
    const grants: AccessGrantDocument[] = [];
    for (const [index, target] of access.targets.entries()) {
      const key = target.type === 'user' ? `user:${target.userId}` : `group:${target.groupId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let resolved: AccessGrantDocument['target'];
      if (target.type === 'group') {
        const group = await this.groups.grantableGroup(principal, target.groupId);
        if (group === null) {
          errors.push({ pointer: `/access/targets/${index}/groupId`, code: 'GROUP_NOT_FOUND' });
          continue;
        }
        resolved = { type: 'group', groupId: group.id };
      } else resolved = { type: 'user', userId: target.userId };
      grants.push({
        id: new ObjectId().toHexString(),
        target: resolved,
        validFrom,
        validTo,
        origin: { type: 'direct' },
        creatorId: principal.sub,
        created: new Date(),
      });
    }
    if (validFrom !== null && validTo !== null && validTo.getTime() <= validFrom.getTime()) {
      errors.push({ pointer: '/access/validTo', code: 'ACCESS_GRANT_INTERVAL_INVALID' });
    }
    if (errors.length > 0) return err({ code: 'VALIDATION_FAILED', errors });
    return ok(grants);
  }

  /**
   * CRS-020 for publishing (#248): the guard document of every chosen group is written in the publishing transaction,
   * as createGrant does; a group deleted meanwhile (its tombstone) refuses the whole publication.
   */
  private async guardGroups(
    session: ClientSession,
    grants: readonly AccessGrantDocument[],
    access: PublishAccess | undefined,
  ): Promise<void> {
    const targets = access?.audience === 'selected' ? access.targets : [];
    for (const grant of grants) {
      const groupId = grant.target.groupId;
      if (grant.target.type !== 'group' || groupId === undefined) continue;
      const guard = await this.guards.findOneAndUpdate(
        { _id: groupId },
        { $set: { expiresAt: new Date(Date.now() + GROUP_GUARD_TTL_MS) }, $setOnInsert: { deletedAtVersion: null } },
        { upsert: true, returnDocument: 'after', session },
      );
      if (guard !== null && guard.deletedAtVersion !== null) {
        const index = targets.findIndex((t) => t.type === 'group' && t.groupId === groupId);
        throw new Abort({
          code: 'VALIDATION_FAILED',
          errors: [{ pointer: `/access/targets/${index}/groupId`, code: 'GROUP_NOT_FOUND' }],
        });
      }
    }
  }

  /** unpublishChapter: published → draft; grants stay (they apply again after publishing). */
  async unpublish(current: ChapterDocument, version: number): Promise<Result<ChapterView, AppError>> {
    // The guard decided on `current`: another version, even a newer one (an owner change), is not written on it.
    if (current.version !== version) return err(await this.conflictOrMissing(current._id));
    let changed = false;
    const result = await this.write(current._id, version, async (session, before) => {
      if (before.state === 'draft') return before;
      changed = true;
      const after = await this.conditionalSet(session, before, { state: 'draft' });
      await this.emit(session, 'ChapterUpdated', after, updatedData(after));
      await this.emit(session, 'ChapterModelsChanged', after, modelsData(after));
      return after;
    });
    if (!result.ok) return result;
    if (changed) this.audited('unpublish', result.value);
    return ok(toView(result.value));
  }

  /**
   * deleteChapter (CH-009, CH-010, R36): only over the version the user saw. `ChapterDeleted` carries the last
   * modelIds and version = last + 1 (the tombstone version, docs/events.md); quizzes detach on it in M3.
   */
  async delete(current: ChapterDocument, version: number): Promise<Result<void, AppError>> {
    // The guard decided on `current`: another version, even a newer one (an owner change), is not written on it.
    if (current.version !== version) return err(await this.conflictOrMissing(current._id));
    try {
      const deleted = await this.transaction(async (session) => {
        const doc = await this.collection.findOneAndDelete(
          { _id: current._id, version: { $eq: version } },
          { session },
        );
        if (doc === null) throw new Abort(await this.conflictOrMissing(current._id, session));
        // FILE-027: its images are no longer used by it (the cleanup deletes them after 24 h if no other chapter does).
        await this.images.unlinkAll(session, doc._id);
        // R56, CH-032: the readers' progress dies with the chapter, in the same transaction (docs/events.md: no event).
        await deleteReadingOfChapter(this.mongo.db(), doc._id, session);
        // CH-042 (PV-13): so does its version history.
        await deleteVersionsOfChapter(this.mongo.db(), doc._id, session);
        await this.events.publish(session, {
          type: 'ChapterDeleted',
          version: EVENT_VERSION,
          aggregate: { type: 'chapter', id: doc._id },
          data: { chapterId: doc._id, modelIds: doc.modelIds, version: doc.version + 1 },
        });
        return doc;
      });
      this.audited('delete', deleted);
      return ok(undefined);
    } catch (e) {
      if (e instanceof Abort) return err(e.appError);
      throw e;
    }
  }

  /**
   * changeChapterOwner (#113, D6): only ownerId changes; the new owner must be a known teacher (R32). ADR 0010 R105:
   * the collaborators stay, the new owner leaves them (an owner is never a collaborator) and the previous owner gets
   * nothing – unless the admin asks for O5 (`keepPreviousOwnerAs: 'edit'`, #394): then the previous owner becomes a
   * co-author in the same write (a known teacher, within the limit of 50; audited as AUD-012).
   */
  async changeOwner(current: ChapterDocument, body: OwnerChange): Promise<Result<ChapterView, AppError>> {
    if (!(await this.owners.isTeacher(body.ownerId))) {
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }] });
    }
    const previous = current.ownerId;
    const keep = body.keepPreviousOwnerAs === 'edit' && previous !== null && previous !== body.ownerId;
    if (keep && !(await this.owners.isTeacher(previous))) return err(keepRefused('COLLABORATOR_NOT_TEACHER'));
    let kept: { from: CollaboratorRight | null; to: CollaboratorRight } | null = null;
    const result = await this.write(current._id, body.version, async (session, before) => {
      kept = null;
      // The previous owner the request was decided for; at the version the client saw it cannot be anyone else.
      if (keep && before.ownerId !== previous) {
        throw new Abort({ code: 'VERSION_CONFLICT', params: { currentVersion: before.version } });
      }
      const was = before.collaborators ?? [];
      let list = was.filter((c) => c.userId !== body.ownerId);
      if (keep) {
        const held = list.find((c) => c.userId === previous);
        if (held?.right !== 'edit') {
          if (held === undefined && list.length >= MAX_COLLABORATORS) {
            throw new Abort(keepRefused('COLLABORATOR_LIMIT_REACHED', { maxCollaborators: MAX_COLLABORATORS }));
          }
          list =
            held === undefined
              ? [...list, { userId: previous, right: 'edit' }]
              : list.map((c) => (c.userId === previous ? { userId: previous, right: 'edit' } : c));
          kept = { from: held?.right ?? null, to: 'edit' };
        }
      }
      const changed = list.length !== was.length || kept !== null;
      const after = await this.conditionalSet(session, before, {
        ownerId: body.ownerId,
        ...(changed ? { collaborators: list } : {}),
      });
      // CRS-029, S1: the inherited grants from courses follow the new owner and collaborators (CRS-035), in this
      // transaction.
      await reconcileChapter(this.mongo.db(), after, session);
      await this.emit(session, 'ChapterUpdated', after, updatedData(after));
      return after;
    });
    if (!result.ok) return result;
    this.audited('owner-changed', result.value);
    const done = kept as { from: CollaboratorRight | null; to: CollaboratorRight } | null;
    if (done !== null && previous !== null) {
      this.audit.record({
        action: 'chapter.collaborators',
        outcome: 'success',
        entity: { type: 'chapter', id: result.value._id, name: result.value.name },
        collaborator: { userId: previous, from: done.from, to: done.to },
      });
    }
    return ok(toView(result.value));
  }

  // -------------------------------------------------------------------------------------------------- collaborators

  /**
   * listChapterCollaborators (CRS-034, ADR 0010 R103): name and login from the known users (null when unknown or
   * erased), sorted by name (unknown last), then by id.
   */
  async listCollaborators(doc: Pick<ChapterDocument, 'collaborators'>): Promise<ChapterCollaboratorView[]> {
    const list = doc.collaborators ?? [];
    const profiles = list.length === 0 ? new Map() : await this.owners.profiles(list.map((c) => c.userId));
    const views = list.map((c): ChapterCollaboratorView => {
      const p = profiles.get(c.userId);
      return { userId: c.userId, name: p?.name ?? null, login: p?.login ?? null, right: c.right };
    });
    return views.sort(
      (a, b) =>
        (a.name === null ? 1 : 0) - (b.name === null ? 1 : 0) ||
        (a.name ?? '').localeCompare(b.name ?? '', 'cs') ||
        a.userId.localeCompare(b.userId),
    );
  }

  /**
   * putChapterCollaborator (CRS-034, CRS-037, AUD-012): gives `userId` the right `right`. The user must be a known
   * teacher (COLLABORATOR_NOT_TEACHER), not the owner (COLLABORATOR_IS_OWNER, decided on the chapter as the transaction
   * reads it), at most MAX_COLLABORATORS (COLLABORATOR_LIMIT_REACHED). Idempotent: the same right again writes nothing.
   * The chapter's `version` does not change (collaborators are not content, no event); the inherited grants from
   * courses are recomputed in the same transaction (CRS-035), so a share reaches at once.
   */
  async putCollaborator(
    current: ChapterDocument,
    userId: string,
    right: CollaboratorRight,
    check: AccessCheck,
  ): Promise<Result<ChapterAccessFields, AppError>> {
    if (!(await this.owners.isTeacher(userId))) return err(collaboratorRefused('COLLABORATOR_NOT_TEACHER'));
    return this.changeCollaborators(current, userId, check, (before) => {
      if (before.ownerId === userId) throw new Abort(collaboratorRefused('COLLABORATOR_IS_OWNER'));
      const list = before.collaborators ?? [];
      const held = list.find((c) => c.userId === userId);
      if (held?.right === right) return null;
      if (held === undefined && list.length >= MAX_COLLABORATORS) {
        throw new Abort(collaboratorRefused('COLLABORATOR_LIMIT_REACHED', { maxCollaborators: MAX_COLLABORATORS }));
      }
      return held === undefined
        ? [...list, { userId, right }]
        : list.map((c) => (c.userId === userId ? { userId, right } : c));
    });
  }

  /**
   * deleteChapterCollaborator (CRS-037, R102): takes the right away; the course grants of that teacher stop reaching the
   * chapter in the same transaction. Not a collaborator: nothing changes, nothing is audited (AUD-004).
   */
  async deleteCollaborator(
    current: ChapterDocument,
    userId: string,
    check: AccessCheck,
  ): Promise<Result<ChapterAccessFields, AppError>> {
    return this.changeCollaborators(current, userId, check, (before) => {
      const list = before.collaborators ?? [];
      return list.some((c) => c.userId === userId) ? list.filter((c) => c.userId !== userId) : null;
    });
  }

  /**
   * One change of the collaborators in its own transaction: re-read the chapter, decide `chapter.manage-collaborators`
   * again on it (`check`, T-B9-10: the guard decided on the chapter the loader read; an owner change in between must
   * not let the old owner hand out a right on the new owner's chapter, R105 – NOT_PERMITTED, audited), let `next`
   * decide the new list (null = no change), write it with `courseSync` bumped by the recomputation of the inherited
   * grants (`writeCollaborators`: every writer that decides about this chapter's reach conflicts with this one,
   * T-B9-11). Not versioned: a concurrent content save does not conflict with it, and an open editor's version stays
   * valid; the check, not a version, is what stops a stale request.
   */
  private async changeCollaborators(
    { _id: id, name }: Pick<ChapterDocument, '_id' | 'name'>,
    userId: string,
    check: AccessCheck,
    next: (before: ChapterAccessFields) => ChapterCollaborator[] | null,
  ): Promise<Result<ChapterAccessFields, AppError>> {
    let change: { from: CollaboratorRight | null; to: CollaboratorRight | null } | null = null;
    let after: ChapterAccessFields;
    try {
      after = await this.transaction(async (session) => {
        change = null;
        const before = await this.requireAllowed(id, check, session);
        const list = next(before);
        if (list === null) return before;
        const written = await writeCollaborators(this.mongo.db(), id, list, session);
        if (written === null) throw new Abort({ code: 'NOT_FOUND' });
        change = {
          from: (before.collaborators ?? []).find((c) => c.userId === userId)?.right ?? null,
          to: list.find((c) => c.userId === userId)?.right ?? null,
        };
        return written;
      });
    } catch (e) {
      if (!(e instanceof Abort)) throw e;
      if (e.appError.code === 'NOT_PERMITTED') {
        this.audit.record({
          action: 'chapter.collaborators',
          outcome: 'denied',
          reason: 'NOT_PERMITTED: the chapter changed hands before the change was written (T-B9-10)',
          permissions: ['chapter.manage-collaborators'],
          entity: { type: 'chapter', id, name },
        });
      }
      return err(e.appError);
    }
    const done = change as { from: CollaboratorRight | null; to: CollaboratorRight | null } | null;
    if (done !== null) {
      this.audit.record({
        action: 'chapter.collaborators',
        outcome: 'success',
        entity: { type: 'chapter', id: after._id, name: after.name },
        collaborator: { userId, from: done.from, to: done.to },
      });
    }
    return ok(after);
  }

  // -------------------------------------------------------------------------------------------------- access grants

  /**
   * listChapterAccessGrants: a group grant names its group (`groupName`) only for a group the caller may see (own; an
   * admin all); null once the group is gone (CRS-020) or when it is another teacher's (CRS-019, DEVCR-V11-1 N6). A user
   * grant names its user (`userName`, CRS-022, #234): the display name only, null for an unknown or erased user.
   */
  async listGrants(doc: ChapterDocument, principal: Principal): Promise<AccessGrantView[]> {
    const now = new Date();
    const groupIds = doc.accessGrants.flatMap((g) =>
      g.target.type === 'group' && g.target.groupId ? [g.target.groupId] : [],
    );
    const userIds = doc.accessGrants.flatMap((g) =>
      g.target.type === 'user' && g.target.userId ? [g.target.userId] : [],
    );
    const [names, users] = await Promise.all([
      groupIds.length === 0 ? new Map<string, string>() : this.groups.groupNames(principal, groupIds),
      userIds.length === 0 ? new Map<string, string>() : this.owners.displayNames(userIds),
    ]);
    return doc.accessGrants.map((g) => grantView(doc._id, g, now, names, users));
  }

  /**
   * createChapterAccessGrant (#119, CRS-002/003). A `group` target (v1.1, CRS-019) must be a group the caller owns (an
   * admin: any group), else 422 GROUP_NOT_FOUND, the same for a missing and a foreign group. The grant is then written
   * in one transaction with the group's guard document (`chapters_groups`): a tombstone left there by the `GroupDeleted`
   * consumer refuses the grant (GROUP_NOT_FOUND), and because both transactions write that document, a deletion that
   * races this write either commits first (then the tombstone is seen here) or conflicts and retries after this grant
   * committed (then the consumer removes it). No interleaving leaves a grant to a deleted group (CRS-020, N9).
   * `check` decides `access-grant.manage` again on the chapter as that transaction reads it.
   */
  async createGrant(
    doc: ChapterDocument,
    input: AccessGrantInput,
    principal: Principal,
    check: AccessCheck,
  ): Promise<Result<AccessGrantView, AppError>> {
    const { target } = input;
    const errors: { pointer: string; code: string }[] = [];
    if (target.type === 'user' && target.userId === undefined) {
      errors.push({ pointer: '/target/userId', code: 'ACCESS_TARGET_USER_REQUIRED' });
    }
    let group: { id: string; name: string } | null = null;
    if (target.type === 'group') {
      group = target.groupId === undefined ? null : await this.groups.grantableGroup(principal, target.groupId);
      if (group === null) errors.push({ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' });
    }
    const validFrom = input.validFrom ? new Date(input.validFrom) : null;
    const validTo = input.validTo ? new Date(input.validTo) : null;
    if (validFrom !== null && validTo !== null && validTo.getTime() <= validFrom.getTime()) {
      errors.push({ pointer: '/validTo', code: 'ACCESS_GRANT_INTERVAL_INVALID' });
    }
    if (errors.length > 0) return err({ code: 'VALIDATION_FAILED', errors });
    const grant: AccessGrantDocument = {
      id: new ObjectId().toHexString(),
      target:
        target.type === 'user'
          ? { type: 'user', userId: target.userId! }
          : group !== null
            ? { type: 'group', groupId: group.id }
            : { type: 'all-authenticated' },
      validFrom,
      validTo,
      origin: { type: 'direct' },
      creatorId: principal.sub,
      created: new Date(),
    };
    const grown = { ...doc, accessGrants: [...doc.accessGrants, grant] };
    if (BSON.calculateObjectSize(grown) > OTHER_WRITE_BSON_BUDGET) return err(CHAPTER_DOCUMENT_TOO_LARGE);
    let matched: number;
    try {
      matched = await this.transaction(async (session) => {
        await this.requireAllowed(doc._id, check, session);
        if (group !== null) {
          const guard = await this.guards.findOneAndUpdate(
            { _id: group.id },
            {
              $set: { expiresAt: new Date(Date.now() + GROUP_GUARD_TTL_MS) },
              $setOnInsert: { deletedAtVersion: null },
            },
            { upsert: true, returnDocument: 'after', session },
          );
          if (guard !== null && guard.deletedAtVersion !== null) {
            throw new Abort({
              code: 'VALIDATION_FAILED',
              errors: [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }],
            });
          }
        }
        // Grants do not change the chapter's version (not its content; an open editor must not conflict).
        const res = await this.collection.updateOne(
          { _id: doc._id, [`accessGrants.${MAX_ACCESS_GRANTS - 1}`]: { $exists: false } },
          { $push: { accessGrants: grant } },
          { session },
        );
        if (res.matchedCount === 1) await noteIdempotentWrite(session, { id: grant.id });
        return res.matchedCount;
      });
    } catch (e) {
      if (e instanceof Abort) return this.grantRefused('create', doc, e.appError);
      if (isTooLarge(e)) return err(CHAPTER_DOCUMENT_TOO_LARGE);
      throw e;
    }
    if (matched === 0) return err(grantLimit());
    this.audit.record({ action: 'create', outcome: 'success', entity: { type: 'access-grant', id: grant.id } });
    const names = group === null ? undefined : new Map([[group.id, group.name]]);
    const users = grant.target.type === 'user' ? await this.owners.displayNames([grant.target.userId!]) : undefined;
    return ok(grantView(doc._id, grant, new Date(), names, users));
  }

  /**
   * The `GroupDeleted` consumer (CRS-020, docs/events.md), in the relay's transaction: leaves the group's tombstone and
   * removes every grant of the group from every chapter. Idempotent (a repeated or older delivery changes nothing new).
   * Grants are not the chapter's content, so the chapter's version does not change (as in createGrant).
   */
  async removeGroupGrants(groupId: string, version: number, session: ClientSession): Promise<void> {
    await this.guards.updateOne(
      { _id: groupId },
      { $max: { deletedAtVersion: version }, $set: { expiresAt: new Date(Date.now() + GROUP_GUARD_TTL_MS) } },
      { upsert: true, session },
    );
    await this.collection.updateMany(
      { 'accessGrants.target.groupId': groupId },
      { $pull: { accessGrants: { 'target.type': 'group', 'target.groupId': groupId } as never } },
      { session },
    );
    // PV-3: inherited grants to the group went with the pull above; the course projection forgets them too, so a later
    // course event cannot write them out again.
    await forgetGroupInCourses(this.mongo.db(), groupId, session);
  }

  /**
   * deleteChapterAccessGrant: a grant inherited from a course is removed in the course (409 GRANT_INHERITED, CRS-005).
   * `check` as in createGrant, on the chapter the removal's transaction reads.
   */
  async deleteGrant(doc: ChapterDocument, grantId: string, check: AccessCheck): Promise<Result<void, AppError>> {
    try {
      await this.transaction(async (session) => {
        const before = await this.requireAllowed(doc._id, check, session);
        const grant = before.accessGrants.find((g) => g.id === grantId);
        if (grant === undefined) throw new Abort({ code: 'NOT_FOUND' });
        if (grant.origin.type === 'course') {
          throw new Abort({ code: 'GRANT_INHERITED', params: { courseId: grant.origin.courseId ?? null } });
        }
        await this.collection.updateOne(
          { _id: doc._id },
          { $pull: { accessGrants: { id: grantId, 'origin.type': 'direct' } as never } },
          { session },
        );
      });
    } catch (e) {
      if (e instanceof Abort) return this.grantRefused('delete', doc, e.appError);
      throw e;
    }
    this.audit.record({ action: 'delete', outcome: 'success', entity: { type: 'access-grant', id: grantId } });
    return ok(undefined);
  }

  // -------------------------------------------------------------------------------------------------------- helpers

  /** All models published; otherwise 422 MODEL_NOT_PUBLISHED with `{ id, name }` (name null = model gone). */
  private async requirePublished(
    modelIds: readonly string[],
    knownMissing: readonly string[] = [],
  ): Promise<Result<void, AppError>> {
    const published = new Set((await this.models.getPublishedModels(modelIds)).map((m) => m.id));
    const notPublished = modelIds.filter((id) => !published.has(id) || knownMissing.includes(id));
    if (notPublished.length === 0) return ok(undefined);
    const names = await this.models.getModelNames(notPublished);
    return err({
      code: 'MODEL_NOT_PUBLISHED',
      params: { models: notPublished.map((id) => ({ id, name: names.get(id) ?? null })) },
    });
  }

  /** The chapter as the write's transaction reads it, the permission decided on it; a refusal aborts. */
  private async requireAllowed(id: string, check: AccessCheck, session: ClientSession): Promise<ChapterAccessFields> {
    const before = await this.collection.findOne<ChapterAccessFields>(
      { _id: id },
      { session, projection: { content: 0 } },
    );
    if (before === null) throw new Abort({ code: 'NOT_FOUND' });
    const refused = check(before);
    if (refused !== null) throw new Abort(refused);
    return before;
  }

  /** A refused grant write; a lost permission is audited as denied on the chapter, as the guard does, once. */
  private grantRefused(action: 'create' | 'delete', doc: ChapterDocument, error: AppError): Result<never, AppError> {
    if (error.code === 'NOT_PERMITTED') {
      this.audit.record({
        action,
        outcome: 'denied',
        reason: 'NOT_PERMITTED: the chapter changed hands before the grant was written',
        permissions: ['access-grant.manage'],
        entity: { type: 'chapter', id: doc._id, name: doc.name },
      });
    }
    return err(error);
  }

  /**
   * One versioned write: inside a transaction, re-read the chapter, let `change` write it conditionally on the
   * expected version and publish its events; a version mismatch aborts with 409 VERSION_CONFLICT (currentVersion), a
   * vanished chapter with 404. `history`: a save of the content (update, restore), whose previous state goes to the
   * version history in this same transaction (CH-042); state, owner and grant changes are not saves of the content.
   */
  private async write(
    id: string,
    expected: number,
    change: (session: ClientSession, before: ChapterDocument) => Promise<ChapterDocument>,
    options: { history?: boolean; worker?: ImportWorker | undefined; check?: WriteCheck | undefined } = {},
  ): Promise<Result<ChapterDocument, AppError>> {
    const store = this.store(options.worker);
    try {
      return ok(
        await this.transaction(async (session) => {
          if (store.fence) await store.fence(session);
          const before = await store.collection.findOne({ _id: id }, { session });
          if (before === null) throw new Abort({ code: 'NOT_FOUND' });
          // PV-12 (S9): the permission first, on the chapter as this transaction reads it.
          const refused = options.check?.(before) ?? null;
          if (refused !== null) throw new Abort(refused);
          if (before.version !== expected) {
            throw new Abort({ code: 'VERSION_CONFLICT', params: { currentVersion: before.version } });
          }
          if (options.history) await recordVersion(store.db, session, before);
          const after = await change(session, before);
          await noteIdempotentWrite(session, { id: id });
          await options.worker?.succeed(session);
          return after;
        }, store.client),
      );
    } catch (e) {
      if (e instanceof Abort) return err(e.appError);
      if (isTooLarge(e)) return err(DOCUMENT_TOO_LARGE);
      throw e;
    }
  }

  /** `$set` + version +1, conditional on the version read in this transaction (a concurrent writer conflicts). */
  private async conditionalSet(
    session: ClientSession,
    before: ChapterDocument,
    set: Partial<ChapterDocument>,
    pushGrants: readonly AccessGrantDocument[] = [],
    collection: Collection<ChapterDocument> = this.collection,
  ): Promise<ChapterDocument> {
    // DEVCR-M2-5 MINOR-2: the stored document must fit Mongo's BSON limit; check the document this write would leave.
    const projected = { ...before, ...set, accessGrants: [...before.accessGrants, ...pushGrants] };
    const budget = set.content === undefined ? OTHER_WRITE_BSON_BUDGET : CONTENT_WRITE_BSON_BUDGET;
    if (BSON.calculateObjectSize(projected) > budget) throw new Abort(DOCUMENT_TOO_LARGE);
    const after = await collection.findOneAndUpdate(
      { _id: before._id, version: before.version },
      {
        $set: { ...set, updated: new Date() },
        $inc: { version: 1 },
        ...(pushGrants.length === 0 ? {} : { $push: { accessGrants: { $each: [...pushGrants] } } }),
      },
      { session, returnDocument: 'after' },
    );
    if (after === null) throw new Abort(await this.conflictOrMissing(before._id, undefined, collection));
    return after;
  }

  private async conflictOrMissing(
    id: string,
    session?: ClientSession,
    collection: Collection<ChapterDocument> = this.collection,
  ): Promise<AppError> {
    const now = await collection.findOne({ _id: id }, session === undefined ? {} : { session });
    return now === null ? { code: 'NOT_FOUND' } : { code: 'VERSION_CONFLICT', params: { currentVersion: now.version } };
  }

  private async transaction<T>(work: (session: ClientSession) => Promise<T>, client = this.mongo): Promise<T> {
    const session = client.startSession();
    try {
      return await session.withTransaction(() => work(session));
    } finally {
      await session.endSession();
    }
  }

  private emit<K extends EventType>(
    session: ClientSession,
    type: K,
    doc: ChapterDocument,
    data: NoInfer<EventData<K>>,
    events: DomainEventPublisher = this.events,
  ): Promise<unknown> {
    return events.publish(session, {
      type,
      version: EVENT_VERSION,
      aggregate: { type: 'chapter', id: doc._id },
      data,
    } as EventInput); // the parameters pair the type with its data
  }

  /**
   * AUD-001: successful writes with entity type, id and name (never content, AUD-003); `permissions`: the matrix actions
   * that allowed it, where the write decides them itself (a content save: a co-author's `chapter.edit-collaborator`).
   */
  private audited(action: string, doc: ChapterDocument, userId?: string, permissions?: readonly string[]): void {
    this.audit.record({
      action,
      outcome: 'success',
      entity: { type: 'chapter', id: doc._id, name: doc.name },
      ...(userId === undefined ? {} : { userId }),
      ...(permissions === undefined ? {} : { permissions }),
    });
  }
}

// ------------------------------------------------------------------------------------------------------------ pure

/** The stored chapter would exceed Mongo's document limit: reported on the content, like parseContent's budget. */
const DOCUMENT_TOO_LARGE: AppError = {
  code: 'CONTENT_INVALID',
  errors: [{ pointer: '/content', code: 'CONTENT_INVALID', params: { reason: 'document-too-large' } }],
};
const CHAPTER_DOCUMENT_TOO_LARGE: AppError = {
  code: 'VALIDATION_FAILED',
  errors: [{ pointer: '', code: 'CHAPTER_DOCUMENT_TOO_LARGE' }],
};
/** CRS-023: "selected" for a published chapter: 409 ACCESS_ALL_EXISTS with a direct "all" grant, else ALREADY_PUBLISHED. */
const refusedChoice = (doc: Pick<ChapterDocument, 'accessGrants'>): AppError => ({
  code: doc.accessGrants.some((g) => g.origin.type === 'direct' && g.target.type === 'all-authenticated')
    ? 'ACCESS_ALL_EXISTS'
    : 'ALREADY_PUBLISHED',
});

/** O5 (#394): the previous owner cannot stay a co-author, reported on the body's `keepPreviousOwnerAs`. */
const keepRefused = (code: string, params?: Record<string, unknown>): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: [{ pointer: '/keepPreviousOwnerAs', code, ...(params === undefined ? {} : { params }) }],
});

/** CRS-034: a refused collaborator, reported on the `userId` path parameter. */
const collaboratorRefused = (code: string, params?: Record<string, unknown>): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: [{ parameter: 'userId', code, ...(params === undefined ? {} : { params }) }],
});

const grantLimit = (): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: [{ pointer: '', code: 'ACCESS_GRANT_LIMIT', params: { max: MAX_ACCESS_GRANTS } }],
});

/**
 * Mongo refused a document over 16 MiB, as probed against mongo 8.0.38 and driver 7 (chapters.test.ts): the server's
 * 10334 (BSONObjectTooLarge, insert), 17419/17420 (the document an update or upsert would leave is too large), the
 * driver's BSONError, or the RangeError ERR_OUT_OF_RANGE of the BSON serializer when the whole command is over its
 * buffer. Only consulted around chapter writes, where nothing else raises those.
 */
export function isTooLarge(e: unknown): boolean {
  const error = e as { code?: unknown; name?: unknown; message?: unknown } | null;
  if (error === null || typeof error !== 'object') return false;
  if (error.code === 10334 || error.code === 17419 || error.code === 17420) return true;
  if (error.name === 'RangeError' && error.code === 'ERR_OUT_OF_RANGE') return true;
  return error.name === 'BSONError' && /larger than the maximum|too large/i.test(String(error.message));
}

/** The stored fields of a prepared chapter. */
function stored(p: PreparedChapter): {
  name: string;
  nameKey: string;
  description: string | null;
  content: ChapterContent;
  mainModelId: string;
  subchapterModels: PreparedChapter['subchapterModels'];
  mainAreas: PreparedChapter['mainAreas'];
  modelIds: string[];
} {
  return {
    name: p.name,
    nameKey: normalizeSearchText(p.name),
    description: p.description,
    content: p.content,
    mainModelId: p.mainModelId,
    subchapterModels: p.subchapterModels,
    mainAreas: p.mainAreas,
    modelIds: p.modelIds,
  };
}

/** docs/events.md: ids, names, state and version only, never content (T-B3-06). */
const changeData = (doc: ChapterDocument) => ({
  chapterId: doc._id,
  name: doc.name,
  state: doc.state,
  version: doc.version,
});
/** ChapterUpdated also names the owner (PV-3, docs/events.md: a new field, backward compatible). */
const updatedData = (doc: ChapterDocument) => ({ ...changeData(doc), ownerId: doc.ownerId });
const modelsData = (doc: ChapterDocument) => ({ ...changeData(doc), modelIds: doc.modelIds });

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function allAuthenticatedGrant(creatorId: string): AccessGrantDocument {
  return {
    id: new ObjectId().toHexString(),
    target: { type: 'all-authenticated' },
    validFrom: null,
    validTo: null,
    origin: { type: 'direct' },
    creatorId,
    created: new Date(),
  };
}

function grantView(
  chapterId: string,
  g: AccessGrantDocument,
  now: Date,
  groupNames?: ReadonlyMap<string, string>,
  userNames?: ReadonlyMap<string, string>,
): AccessGrantView {
  return {
    id: g.id,
    chapterId,
    target: g.target,
    validFrom: g.validFrom?.toISOString() ?? null,
    validTo: g.validTo?.toISOString() ?? null,
    origin: g.origin,
    active: grantActive(g, now),
    ...(g.target.type === 'group' ? { groupName: groupNames?.get(g.target.groupId ?? '') ?? null } : {}),
    ...(g.target.type === 'user' ? { userName: userNames?.get(g.target.userId ?? '') ?? null } : {}),
    creatorId: g.creatorId,
    created: g.created.toISOString(),
  };
}
