import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type Db, type MongoClient } from 'mongodb';
import { areaExists, normalizeSearchText, type ChapterContent } from '@mish/content';
import {
  decide,
  DomainEventPublisher,
  err,
  KIT_AUDIT,
  KIT_MATRIX,
  KIT_MONGO,
  ok,
  type AppError,
  type AuditLog,
  type PermissionMatrix,
  type Principal,
  type Result,
  transact,
  TransactionAbort,
  versionProblem,
  KIT_LOGGER,
  type Logger,
} from '@mish/service-kit';
import { chapterFacts, type AccessCheck } from './access';
import {
  CHAPTERS_COLLECTION,
  MAX_COLLABORATORS,
  toView,
  type PublishAccess,
  type ChapterDocument,
  type ChapterInput,
  type CollaboratorRight,
  type ChapterView,
  type OwnerChange,
} from './chapter';
import { ModelsPublicApi } from '../models';
import { UsersPublicApi } from '../users';
import { GroupDirectory, OwnerDirectory } from './ports';
import { ImagesService, type ImageActor } from './images';
import type { AccessGrantInput } from '../../shared/grant-input';
import { deleteReadingOfChapter } from './reading/reading';
import { reconcileChapter } from './course-grants';
import { auditSample, clearSample } from './sample/sample';
import { storeChapterIssues } from './chapter-issues';
import { loadAreas, prepareChapter, type PreparedChapter } from './validate';
import { saveChanges } from './versions/changes';
import { currentFacts, MAX_NAMED_VERSIONS, type VersionFacts } from './versions/version';
import {
  blockIdsInHistory,
  countNamedVersions,
  deleteVersionsOfChapter,
  findVersion,
  labelVersion,
} from './versions/versions';
import { ChapterStore, type WriteCheck } from './chapter-store';
import { ChapterAccessGrants } from './chapter-access-grants';
import { ChapterCollaborators } from './chapter-collaborators';
import { ChapterPublishing } from './chapter-publishing';
import { audited, changeData, emit, EVENT_VERSION, modelsData, requirePublished, updatedData } from './chapter-writes';

/** Where a job (the Moodle import) writes: the worker's own pool and its lease fence (W7). */
export interface ImportWorker {
  readonly client: MongoClient;
  readonly db: Db;
  fence(session: ClientSession): Promise<void>;
  /** The import's operation succeeds in the transaction that writes the chapter (#566). */
  succeed(session: ClientSession): Promise<void>;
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
    private readonly users: UsersPublicApi,
    private readonly groups: GroupDirectory,
    private readonly images: ImagesService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {}

  get collection(): Collection<ChapterDocument> {
    return this.mongo.db().collection<ChapterDocument>(CHAPTERS_COLLECTION);
  }

  /** A job writes through the worker's own pool (bulkhead, AS-02), fenced by its lease; a request through the app's. */
  private store(worker?: ImportWorker): ChapterStore {
    if (worker === undefined)
      return new ChapterStore({ client: this.mongo, db: this.mongo.db(), collection: this.collection });
    return new ChapterStore({
      client: worker.client,
      db: worker.db,
      collection: worker.db.collection<ChapterDocument>(CHAPTERS_COLLECTION),
      fence: (session) => worker.fence(session),
      succeed: (session) => worker.succeed(session),
    });
  }

  /** The outbox of the pool `store(worker)` writes to. */
  private publisher(worker?: ImportWorker): DomainEventPublisher {
    return worker ? new DomainEventPublisher(worker.db) : this.events;
  }

  get(id: string): Promise<ChapterDocument | null> {
    return this.collection.findOne({ _id: id });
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
    const store = this.store(worker);
    const events = this.publisher(worker);
    const inserted = await store.insert(doc, async (session) => {
      await storeChapterIssues(store.db, this.models, session, doc); // CH-039 (PV-8)
      // FILE-027: the images this chapter uses, in the same transaction.
      const unlinked = await this.images.link(store.db, session, id, images.value.imageIds);
      if (unlinked !== null) throw new TransactionAbort(unlinked);
      await emit(events, session, 'ChapterCreated', doc, changeData(doc));
      await emit(events, session, 'ChapterModelsChanged', doc, modelsData(doc));
    });
    if (!inserted.ok) return inserted;
    audited(this.audit, 'create', doc);
    return inserted;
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
    audited(this.audit, action, result.value, undefined, by.ok ? by.value.matched : undefined);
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
    const current = await store.load(target.id);
    if (current === null) return err({ code: 'NOT_FOUND' });
    const refused = target.check(current);
    if (refused !== null) return err(refused);
    if (current.version !== target.version) {
      return err(versionProblem(current));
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
    if (result.ok) audited(this.audit, 'update', result.value, target.actorId);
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
    // CH-079: counted before the transaction. It compares `current`: over any other version the write is refused below.
    const changes = current.version === input.version ? this.changesOf(current, { ...prepared.value, content }) : null;
    const store = this.store(options.worker);
    const events = this.publisher(options.worker);
    return store.write(
      current._id,
      input.version,
      async (session, before) => {
        // Decided on the state read in the transaction: a chapter published meanwhile is checked too.
        if (before.state === 'published') {
          const published = await requirePublished(this.models, prepared.value.modelIds);
          if (!published.ok) throw new TransactionAbort(published.error);
        }
        const after = await store.set(session, before, {
          ...stored({ ...prepared.value, content }),
          savedBy: actor.sub,
          savedAt: new Date(),
          savedChanges: changes,
          savedLabel: null,
        });
        await storeChapterIssues(store.db, this.models, session, after); // CH-039 (PV-8)
        const unlinked = await this.images.link(store.db, session, after._id, images.value.imageIds);
        if (unlinked !== null) throw new TransactionAbort(unlinked);
        await emit(events, session, 'ChapterUpdated', after, updatedData(after));
        if (before.name !== after.name || !sameIds(before.modelIds, after.modelIds)) {
          await emit(events, session, 'ChapterModelsChanged', after, modelsData(after));
        }
        return after;
      },
      { history: true, check: options.check },
    );
  }

  /** CH-079: a summary that cannot be counted is left out; it never fails the save. */
  private changesOf(current: ChapterDocument, next: Parameters<typeof saveChanges>[1]) {
    try {
      return saveChanges(current, next);
    } catch (error) {
      this.logger.warn({ err: error, 'mish.entity.id': current._id }, 'changes of a save not counted');
      return null;
    }
  }

  /**
   * setChapterVersionLabel (CH-080): names the current state or a version of the history, or takes the name away. Not a
   * save: the chapter's `version` and `updated` stay. The chapter document is written first, so that a save or another
   * naming of this chapter conflicts and runs again; the right to read the history is decided on it (T-B7-15).
   */
  async labelVersion(
    current: ChapterDocument,
    versionNumber: number,
    label: string | null,
    principal: Principal,
  ): Promise<Result<VersionFacts, AppError>> {
    const check = this.contentCheck('setChapterVersionLabel', principal);
    const result = await transact(this.mongo, async (session) => {
      const chapter = await this.collection.findOneAndUpdate(
        { _id: current._id },
        { $inc: { labelSync: 1 } },
        { session, returnDocument: 'after' },
      );
      if (chapter === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
      const refused = check(chapter);
      if (refused !== null) throw new TransactionAbort(refused);
      const db = this.mongo.db();
      const now = currentFacts(chapter);
      let named: VersionFacts | null;
      if (versionNumber === chapter.version) {
        await this.collection.updateOne({ _id: chapter._id }, { $set: { savedLabel: label } }, { session });
        named = { ...now, label };
      } else {
        named = await labelVersion(db, session, chapter._id, versionNumber, label);
      }
      // Not found before the limit; either way the abort takes the write back.
      if (named === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
      if (label !== null) {
        const here = now.version !== versionNumber && now.label !== null ? 1 : 0;
        const others = here + (await countNamedVersions(db, chapter._id, versionNumber, session));
        if (others >= MAX_NAMED_VERSIONS) throw new TransactionAbort(LABEL_LIMIT);
      }
      return named;
    });
    const entity = { type: 'chapter', id: current._id, name: current.name };
    if (result.ok) this.audit.record({ action: 'chapter.version-label', outcome: 'success', entity });
    else if (result.error.code === 'NOT_PERMITTED') {
      this.audit.record({
        action: 'chapter.version-label',
        outcome: 'denied',
        reason: 'NOT_PERMITTED: the right to read the history changed before the write (T-B7-15)',
        permissions: this.matrix.operations.get('setChapterVersionLabel') ?? [],
        entity,
      });
    }
    return result;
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
      return err(versionProblem(current));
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

  /** publishChapter, see `ChapterPublishing.publish`. */
  publish(current: ChapterDocument, version: number, principal: Principal, access?: PublishAccess) {
    return this.publishing().publish(current, version, principal, access);
  }

  /** unpublishChapter: published → draft. */
  unpublish(current: ChapterDocument, version: number) {
    return this.publishing().unpublish(current, version);
  }

  private publishing(): ChapterPublishing {
    return new ChapterPublishing(this.store(), this.events, this.audit, this.models, this.groups);
  }

  /**
   * deleteChapter (CH-009, CH-010, R36): only over the version the user saw. `ChapterDeleted` carries the last
   * modelIds and version = last + 1 (the tombstone version, docs/events.md); quizzes detach on it in M3.
   */
  async delete(current: ChapterDocument, version: number): Promise<Result<void, AppError>> {
    const store = this.store();
    // The guard decided on `current`: another version, even a newer one (an owner change), is not written on it.
    if (current.version !== version) return err(await store.conflictOrMissing(current._id));
    let wasSample = false;
    const deleted = await store.remove(current._id, version, async (session, doc) => {
      // FILE-027: its images are no longer used by it (the cleanup deletes them after 24 h if no other chapter does).
      await this.images.unlinkAll(session, doc._id);
      wasSample = await clearSample(this.mongo.db(), doc._id, session);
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
    });
    if (!deleted.ok) return deleted;
    audited(this.audit, 'delete', deleted.value);
    if (wasSample) {
      const entity = auditSample(deleted.value);
      this.audit.record({ action: 'chapter.unpublish-sample', outcome: 'success', entity });
    }
    return ok(undefined);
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
    const store = this.store();
    const result = await store.write(current._id, body.version, async (session, before) => {
      kept = null;
      // The previous owner the request was decided for; at the version the client saw it cannot be anyone else.
      if (keep && before.ownerId !== previous) {
        throw new TransactionAbort(versionProblem(before));
      }
      const was = before.collaborators ?? [];
      let list = was.filter((c) => c.userId !== body.ownerId);
      if (keep) {
        const held = list.find((c) => c.userId === previous);
        if (held?.right !== 'edit') {
          if (held === undefined && list.length >= MAX_COLLABORATORS) {
            throw new TransactionAbort(
              keepRefused('COLLABORATOR_LIMIT_REACHED', { maxCollaborators: MAX_COLLABORATORS }),
            );
          }
          list =
            held === undefined
              ? [...list, { userId: previous, right: 'edit' }]
              : list.map((c) => (c.userId === previous ? { userId: previous, right: 'edit' } : c));
          kept = { from: held?.right ?? null, to: 'edit' };
        }
      }
      const changed = list.length !== was.length || kept !== null;
      const after = await store.set(
        session,
        before,
        { ownerId: body.ownerId, ...(changed ? { collaborators: list } : {}) },
        [],
        true,
      );
      // CRS-029, S1: the inherited grants from courses follow the new owner and collaborators (CRS-035), in this
      // transaction.
      await reconcileChapter(this.mongo.db(), after, session);
      await emit(this.events, session, 'ChapterUpdated', after, updatedData(after));
      return after;
    });
    if (!result.ok) return result;
    audited(this.audit, 'owner-changed', result.value);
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

  // ----------------------------------------------------------------------------- collaborators (ChapterCollaborators)

  collaboratorImpact(doc: ChapterDocument, userId: string) {
    return this.collaborators().impact(doc, userId);
  }

  listCollaborators(doc: Pick<ChapterDocument, 'collaborators'>) {
    return this.collaborators().list(doc);
  }

  putCollaborator(current: ChapterDocument, userId: string, right: CollaboratorRight, check: AccessCheck) {
    return this.collaborators().put(current, userId, right, check);
  }

  deleteCollaborator(current: ChapterDocument, userId: string, check: AccessCheck) {
    return this.collaborators().delete(current, userId, check);
  }

  private collaborators(): ChapterCollaborators {
    return new ChapterCollaborators(this.mongo, this.audit, this.owners, this.groups);
  }

  // ------------------------------------------------------------------------------ access grants (ChapterAccessGrants)

  listGrants(doc: ChapterDocument, principal: Principal) {
    return this.grants().list(doc, principal);
  }

  createGrant(doc: ChapterDocument, input: AccessGrantInput, principal: Principal, check: AccessCheck) {
    return this.grants().create(doc, input, principal, check);
  }

  deleteGrant(doc: ChapterDocument, grantId: string, check: AccessCheck) {
    return this.grants().delete(doc, grantId, check);
  }

  /** The `GroupDeleted` consumer (CRS-020), in the relay's transaction. */
  removeGroupGrants(groupId: string, version: number, session: ClientSession) {
    return this.grants().removeGroup(groupId, version, session);
  }

  private grants(): ChapterAccessGrants {
    return new ChapterAccessGrants(this.mongo, this.collection, this.audit, this.owners, this.groups);
  }
}

// ------------------------------------------------------------------------------------------------------------ pure

/** O5 (#394): the previous owner cannot stay a co-author, reported on the body's `keepPreviousOwnerAs`. */
const keepRefused = (code: string, params?: Record<string, unknown>): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: [{ pointer: '/keepPreviousOwnerAs', code, ...(params === undefined ? {} : { params }) }],
});

const LABEL_LIMIT: AppError = {
  code: 'VALIDATION_FAILED',
  errors: [
    { pointer: '/label', code: 'VERSION_LABEL_LIMIT_REACHED', params: { maxNamedVersions: MAX_NAMED_VERSIONS } },
  ],
};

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

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
