import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type Filter, type MongoClient } from 'mongodb';
import {
  checkQuizForPublish,
  checkQuizRefs,
  maxScore,
  MAX_FINDINGS,
  parseQuiz,
  quizModelIds,
  type Finding,
  type ModelCheckRef,
  type Quiz,
  type QuizInput,
  passPercentOf,
} from '@mish/quiz-core';
import {
  DomainEventPublisher,
  type EventInput,
  err,
  KIT_AUDIT,
  KIT_MONGO,
  ok,
  type AppError,
  type AuditLog,
  type PendingFilter,
  type Principal,
  type Result,
  noteIdempotentWrite,
  transact,
  TransactionAbort,
  lastSave,
  versionProblem,
} from '@mish/service-kit';
import type { EventData, EventType } from '../../shared/events';
import { normalizeSearchText } from '@mish/content';
import { ChaptersPublicApi } from '../chapters';
import { ModelsPublicApi } from '../models';
import { UsersPublicApi } from '../users';
import { touchIssueGuards } from '../../shared/issue-guard';
import { readFilter } from './access';
import { listConditions } from './list-query';
import { listSort } from '../../shared/list-query';
import { QuizOwnerDirectory } from './ports';
import { TimeExceptionsService } from './time-exceptions.service';
import {
  CHAPTER_GUARDS_COLLECTION,
  LIST_PROJECTION,
  QUIZ_ISSUE_MODELS_COLLECTION,
  QUIZZES_COLLECTION,
  toCoreQuiz,
  toQuickView,
  type ChapterGuardDocument,
  type ListQuery,
  type PublicationState,
  type QuickQuizView,
  type QuizDocument,
  type QuizInputShape,
} from './quiz';

const EVENT_VERSION = 1;

/**
 * R41 / PLAN-M3 §8: itemIds and questionIds are minted in author order, so they MUST be random
 * and non-monotonic – a time-ordered id (ObjectId, ULID, UUIDv7) or a counter would let anyone who sees the shuffled
 * items sort them by id and recover the author order, i.e. the ordering key (QZ-017). UUID v4 from the CSPRNG.
 */
export const makeItemId = (): string => randomUUID();

/** A prepared write: the normalized, valid quiz and what is derived from it. */
interface Prepared {
  readonly quiz: Quiz;
  readonly chapterName: string | null;
  readonly modelIds: string[];
  /** MODEL_NOT_PUBLISHED / AREA_NOT_FOUND findings (save never fails on a draft model, R43). */
  readonly publishFindings: Finding[];
}

const toErrors = (findings: readonly Finding[]) =>
  findings
    .slice(0, MAX_FINDINGS)
    .map((f) => (f.params === undefined ? { pointer: f.pointer, code: f.code } : { ...f, params: { ...f.params } }));
const validationFailed = (findings: readonly Finding[]): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: toErrors(findings),
});
const CHAPTER_NOT_FOUND: Finding = { pointer: '/chapterId', code: 'CHAPTER_NOT_FOUND' };
const CHAPTER_NOT_SHARED: Finding = { pointer: '/chapterId', code: 'CHAPTER_NOT_SHARED' };

/**
 * The quizzes module's core (#26, #58, ADR 0006 R41–R43, R49). Every write is one transaction: the data, a conditional
 * write on `version` (QZ-033: 409 VERSION_CONFLICT with currentVersion) and its domain events in the outbox (AS-03,
 * docs/events.md), so a rolled-back write leaves no event behind. Authorization happened in the guard (matrix); the
 * domain rules come here, after it (AUTH-021, #80). Bodies are normalized and validated by @mish/quiz-core (one source
 * of the rules for the editor and the server, R42).
 */
@Injectable()
export class QuizzesService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly events: DomainEventPublisher,
    private readonly models: ModelsPublicApi,
    private readonly chapters: ChaptersPublicApi,
    private readonly owners: QuizOwnerDirectory,
    private readonly users: UsersPublicApi,
    private readonly exceptions: TimeExceptionsService,
  ) {}

  get collection(): Collection<QuizDocument> {
    return this.mongo.db().collection<QuizDocument>(QUIZZES_COLLECTION);
  }

  private get guards(): Collection<ChapterGuardDocument> {
    return this.mongo.db().collection<ChapterGuardDocument>(CHAPTER_GUARDS_COLLECTION);
  }

  get(id: string): Promise<QuizDocument | null> {
    return this.collection.findOne({ _id: id });
  }

  // ------------------------------------------------------------------------------------------------------- reading

  /**
   * listQuizzes (QZ-042, SRC-009): the matrix filter (R49: student published + chapter-access, teacher and admin
   * everything) is part of the query, so hidden quizzes are left out of the elements *and* of `total`; no 403.
   */
  async list(
    query: ListQuery,
    filter: PendingFilter,
    principal: Principal,
    findingsOf: (doc: Pick<QuizDocument, 'ownerId' | 'issueCount'>) => { issueCount?: number },
  ): Promise<{ total: number; page: number; elements: QuickQuizView[] }> {
    const empty = { total: 0, page: query.page, elements: [] };
    const access = await readFilter(filter, principal, () => this.readableChapterIds(principal));
    if (access === null) return empty;
    const and: Filter<QuizDocument>[] = [access, ...listConditions(query)];
    const where: Filter<QuizDocument> = and.length === 1 ? and[0]! : { $and: and };
    const sort = listSort(query);
    const [docs, total] = await Promise.all([
      this.collection
        .find(where, { projection: LIST_PROJECTION })
        .sort(sort)
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.collection.countDocuments(where),
    ]);
    // QZ-095: only the caller's own limit, never anybody's exceptions.
    const own = await this.exceptions.ownLimits(docs, principal.sub);
    const elements = docs.map((doc) => ({
      ...toQuickView(doc),
      ...findingsOf(doc),
      ...(own.has(doc._id) && { ownTimeLimit: own.get(doc._id)! }),
    }));
    return { total, page: query.page, elements };
  }

  /** Chapters of published quizzes the caller may read (chapter-access in lists, one filterReadable call). */
  private async readableChapterIds(principal: Principal): Promise<string[]> {
    const ids = (await this.collection.distinct('chapterId', { state: 'published', chapterId: { $ne: null } })).filter(
      (id): id is string => typeof id === 'string',
    );
    return ids.length === 0 ? [] : this.chapters.filterReadable(principal, ids);
  }

  /**
   * The models of the given ids as the quiz-core checks need them (R43): exists (areas), published. Read synchronously
   * from `models` (its primary data); a missing entry = the model does not exist.
   */
  async modelRefs(modelIds: readonly string[]): Promise<Map<string, ModelCheckRef>> {
    const unique = [...new Set(modelIds)];
    if (unique.length === 0) return new Map();
    const [published, areas] = await Promise.all([
      this.models.getPublishedModels(unique),
      Promise.all(unique.map(async (id) => [id, await this.models.getAreas(id)] as const)),
    ]);
    const pub = new Set(published.map((m) => m.id));
    const out = new Map<string, ModelCheckRef>();
    for (const [id, a] of areas) if (a !== null) out.set(id, { published: pub.has(id), areas: a });
    return out;
  }

  /** `issues` of the detail (R43, QZ-043): the quiz checked against the current models, as if it were published. */
  async issues(doc: QuizDocument): Promise<Finding[]> {
    return this.findings(toCoreQuiz(doc), doc.modelIds);
  }

  /** The findings of `quiz` against the current models (QZ-043): the detail's `issues` and the stored count. */
  private async findings(quiz: Quiz, modelIds: readonly string[]): Promise<Finding[]> {
    if (modelIds.length === 0) return [];
    return checkQuizRefs(quiz, { models: await this.modelRefs(modelIds) }, 'publish').slice(0, MAX_FINDINGS);
  }

  /**
   * QZ-049: the stored `issueCount` – the number of findings of `issues` (QZ-043) against the models as they are now.
   * Every write that changes the questions stores it in its transaction; the model events recompute it
   * (issue-projection.ts). Called inside the transaction's callback: it first touches the guard of every model
   * (shared/issue-guard.ts), so it conflicts with a concurrent consumer of those models, then reads the areas; a
   * retried write counts against fresh areas.
   */
  async issueCount(session: ClientSession, quiz: Quiz, modelIds: readonly string[]): Promise<number> {
    await touchIssueGuards(this.mongo.db(), QUIZ_ISSUE_MODELS_COLLECTION, modelIds, session);
    return (await this.findings(quiz, modelIds)).length;
  }

  // -------------------------------------------------------------------------------------------------------- writes

  /**
   * createQuiz (AUTH-012, QZ-034: draft, server ids QZ-037, caller is author and owner, version 1). Events QuizChanged
   * + QuizModelsChanged (always on create, docs/events.md).
   */
  async create(input: QuizInputShape, principal: Principal): Promise<Result<QuizDocument, AppError>> {
    const prepared = await this.prepare(input, null, 'draft', principal);
    if (!prepared.ok) return prepared;
    const refused = await this.publicationError(prepared.value.quiz, prepared.value.publishFindings, false);
    if (refused !== null) return err(refused);
    const now = new Date();
    const creatorName = await this.users.displayName(principal.sub);
    const doc: QuizDocument = {
      _id: new ObjectId().toHexString(),
      ...stored(prepared.value),
      state: 'draft',
      ownerId: principal.sub,
      creatorId: principal.sub,
      creatorName,
      creatorNameKey: normalizeSearchText(creatorName ?? ''),
      created: now,
      updated: now,
      version: 1,
    };
    const created = await transact(this.mongo, async (session) => {
      if (doc.chapterId !== null) await this.touchChapter(session, doc.chapterId);
      doc.issueCount = await this.issueCount(session, prepared.value.quiz, doc.modelIds);
      await this.collection.insertOne(doc, { session });
      await noteIdempotentWrite(session, { id: doc._id });
      await this.emit(session, 'QuizChanged', doc, changeData(doc));
      await this.emit(session, 'QuizModelsChanged', doc, modelsData(doc));
    });
    if (!created.ok) return created;
    this.audited('create', doc);
    return ok(doc);
  }

  /**
   * updateQuiz: QZ-028 (author, owner, created unchanged), itemIds kept only from the stored version of the same
   * question (R41, QZ-037); a published quiz stays published and is checked as on publishing (QZ-034), a draft may be
   * unfinished (QZ-070).
   */
  async update(
    current: QuizDocument,
    input: QuizInputShape & { version: number },
    principal: Principal,
  ): Promise<Result<QuizDocument, AppError>> {
    // QZ-033: stale writes are refused before any work on them.
    if (current.version !== input.version) {
      return err(versionProblem(current));
    }
    // The state cannot differ at the write: every change of it raises the version, which the write compares.
    const prepared = await this.prepare(input, toCoreQuiz(current), current.state, principal);
    if (!prepared.ok) return prepared;
    const p = prepared.value;
    const result = await this.write(current._id, input.version, async (session, before) => {
      // Decided on the state read in the transaction: a quiz published meanwhile is checked too.
      const refused = await this.publicationError(p.quiz, p.publishFindings, before.state === 'published');
      if (refused !== null) throw new TransactionAbort(refused);
      // The ids were minted against `current`; a different stored version would make them stale.
      if (before.version !== current.version) {
        throw new TransactionAbort(versionProblem(before));
      }
      const set = { ...stored(p), issueCount: await this.issueCount(session, p.quiz, p.modelIds) };
      if (set.chapterId !== null) await this.touchChapter(session, set.chapterId);
      const after = await this.conditionalSet(session, before, set);
      await this.emit(session, 'QuizChanged', after, changeData(after));
      if (before.name !== after.name || !sameIds(before.modelIds, after.modelIds)) {
        await this.emit(session, 'QuizModelsChanged', after, modelsData(after));
      }
      return after;
    });
    if (result.ok) this.audited('update', result.value);
    return result;
  }

  /**
   * publishQuiz (#58, QZ-034, R43): checkQuizForPublish in the contract's order – rules and chapter (422
   * VALIDATION_FAILED), models published (MODEL_NOT_PUBLISHED with `{ id, name }`), areas (AREA_NOT_FOUND) – then
   * draft → published. An already published quiz stays as it is.
   */
  async publish(current: QuizDocument, version: number): Promise<Result<QuizDocument, AppError>> {
    // The checks run on `current`; the transaction publishes only that same version (as publishChapter).
    if (current.version !== version) {
      return err(versionProblem(current));
    }
    const quiz = toCoreQuiz(current);
    const chapterExists =
      current.chapterId === null
        ? undefined
        : (await this.chapters.getChapterNames([current.chapterId])).has(current.chapterId);
    const findings = checkQuizForPublish(quiz, {
      models: await this.modelRefs(current.modelIds),
      ...(chapterExists === undefined ? {} : { chapterExists }),
    });
    const blocking = findings.filter((f) => f.code !== 'MODEL_NOT_PUBLISHED' && f.code !== 'AREA_NOT_FOUND');
    if (blocking.length > 0) return err(validationFailed(blocking));
    const refused = await this.publicationError(quiz, findings, true);
    if (refused !== null) return err(refused);

    let changed = false;
    const result = await this.write(current._id, version, async (session, before) => {
      if (before.state === 'published') return before;
      changed = true;
      const after = await this.conditionalSet(session, before, { state: 'published' });
      await this.emit(session, 'QuizChanged', after, changeData(after));
      await this.emit(session, 'QuizPublished', after, { quizId: after._id, name: after.name, version: after.version });
      await this.emit(session, 'QuizModelsChanged', after, modelsData(after));
      return after;
    });
    if (result.ok && changed) this.audited('publish', result.value);
    return result;
  }

  /** unpublishQuiz (#58): published → draft; running attempts finish from their snapshot (R44, ASM-058). */
  async unpublish(current: QuizDocument, version: number): Promise<Result<QuizDocument, AppError>> {
    // The guard decided on `current`: another version, even a newer one (an owner change), is not written on it.
    if (current.version !== version) return err(await this.conflictOrMissing(current._id));
    let changed = false;
    const result = await this.write(current._id, version, async (session, before) => {
      if (before.state === 'draft') return before;
      changed = true;
      const after = await this.conditionalSet(session, before, { state: 'draft' });
      await this.emit(session, 'QuizChanged', after, changeData(after));
      await this.emit(session, 'QuizUnpublished', after, {
        quizId: after._id,
        name: after.name,
        version: after.version,
      });
      await this.emit(session, 'QuizModelsChanged', after, modelsData(after));
      return after;
    });
    if (result.ok && changed) this.audited('unpublish', result.value);
    return result;
  }

  /**
   * deleteQuiz (QZ-041): only over the version the user saw. `QuizDeleted` carries the last owner and modelIds and
   * version = last + 1 (tombstone, docs/events.md): it frees the models (R27) and keeps the last owner for results (R49).
   */
  async delete(current: QuizDocument, version: number): Promise<Result<void, AppError>> {
    // The guard decided on `current`: another version, even a newer one (an owner change), is not deleted on it.
    if (current.version !== version) return err(await this.conflictOrMissing(current._id));
    const deleted = await transact(this.mongo, async (session) => {
      const doc = await this.collection.findOneAndDelete({ _id: current._id, version: { $eq: version } }, { session });
      if (doc === null) throw new TransactionAbort(await this.conflictOrMissing(current._id, session));
      await this.exceptions.removeQuiz(doc._id, session);
      await this.emit(session, 'QuizDeleted', doc, {
        quizId: doc._id,
        name: doc.name,
        ownerId: doc.ownerId,
        modelIds: doc.modelIds,
        version: doc.version + 1,
      });
      return doc;
    });
    if (!deleted.ok) return deleted;
    this.audited('delete', deleted.value);
    return ok(undefined);
  }

  /** changeQuizOwner (#113, D6, QZ-044): only ownerId changes; the new owner must be a known teacher (R32). */
  async changeOwner(
    current: QuizDocument,
    body: { ownerId: string; version: number },
  ): Promise<Result<QuizDocument, AppError>> {
    if (!(await this.owners.isTeacher(body.ownerId))) {
      return err({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }] });
    }
    const result = await this.write(current._id, body.version, async (session, before) => {
      const after = await this.conditionalSet(session, before, { ownerId: body.ownerId }, true);
      await this.emit(session, 'QuizChanged', after, changeData(after));
      return after;
    });
    if (result.ok) this.audited('owner-changed', result.value);
    return result;
  }

  /**
   * ChapterDeleted (QZ-031, QZ-046, CH-009, docs/events.md): marks the chapter's guard deleted with the tombstone
   * version and detaches every quiz of the chapter (chapterId and chapterName null, QZ-004: a quiz without a chapter
   * is valid). Fail closed (QZ-046): a published quiz is unpublished in the same write, because a
   * published quiz without a chapter is visible to everyone (Q11 A) – deleting a hidden chapter must not widen access.
   * Each quiz gets version + 1 and QuizChanged; an unpublished one also QuizUnpublished and QuizModelsChanged (state).
   * Running attempts finish from their snapshot (R44, ASM-058). Runs in the consumer's transaction; a repeated or older
   * delivery finds the tombstone and does nothing. Returns the number of detached quizzes.
   */
  async detachChapter(chapterId: string, version: number, session: ClientSession): Promise<number> {
    const guard = await this.guards.findOne({ _id: chapterId }, { session });
    if (guard?.deleted === true && (guard.version ?? 0) >= version) return 0;
    await this.guards.updateOne({ _id: chapterId }, { $set: { deleted: true, version } }, { session, upsert: true });
    const ids = await this.collection.find({ chapterId }, { session, projection: { _id: 1 } }).toArray();
    let detached = 0;
    for (const { _id } of ids) {
      const before = await this.collection.findOneAndUpdate(
        { _id, chapterId },
        {
          $set: { chapterId: null, chapterName: null, state: 'draft', updated: new Date() },
          $inc: { version: 1 },
        },
        { session, returnDocument: 'before' },
      );
      if (before === null) continue;
      const after: QuizDocument = {
        ...before,
        chapterId: null,
        chapterName: null,
        state: 'draft',
        version: before.version + 1,
      };
      detached++;
      await this.emit(session, 'QuizChanged', after, changeData(after));
      if (before.state === 'published') {
        await this.emit(session, 'QuizUnpublished', after, {
          quizId: after._id,
          name: after.name,
          version: after.version,
        });
        await this.emit(session, 'QuizModelsChanged', after, modelsData(after));
      }
    }
    return detached;
  }

  // -------------------------------------------------------------------------------------------------------- helpers

  /**
   * normalizeQuiz + validateQuiz (quiz-core, ids from makeItemId), the chapter (QZ-004: exists, its name is stored;
   * QZ-091: a new or changed one must be the caller's to join) and the references of texture questions (QZ-024: model and texture exist) – all as 422 VALIDATION_FAILED with
   * pointers (QZ-011). The model publication and area findings are returned for the caller to order (R43). A draft
   * leaves out what is only unfinished (QZ-070); publishing judges all of it (checkQuizForPublish).
   */
  private async prepare(
    input: QuizInputShape,
    previous: Quiz | null,
    state: PublicationState,
    principal: Principal,
  ): Promise<Result<Prepared, AppError>> {
    const { version: _version, ...body } = input as QuizInputShape & { version?: number };
    const draft = state === 'draft';
    const parsed = parseQuiz(body as unknown as QuizInput, { makeId: makeItemId, previous, draft });
    if (!parsed.ok) return err(validationFailed(parsed.findings));
    const quiz = parsed.quiz;
    const findings: Finding[] = [];
    let chapterName: string | null = null;
    if (quiz.chapterId !== null) {
      chapterName = (await this.chapters.getChapterNames([quiz.chapterId])).get(quiz.chapterId) ?? null;
      // QZ-091: only a new or changed join needs the right; what is joined stays, also when the right ended.
      const right =
        chapterName !== null && quiz.chapterId !== previous?.chapterId
          ? await this.chapters.joinRight(principal, quiz.chapterId)
          : 'allowed';
      if (chapterName === null || right === 'not-found') findings.push(CHAPTER_NOT_FOUND);
      else if (right === 'not-shared') findings.push(CHAPTER_NOT_SHARED);
    }
    const modelIds = quizModelIds(quiz);
    const models = await this.modelRefs(modelIds);
    findings.push(...checkQuizRefs(quiz, { models }, 'save'));
    if (findings.length > 0) return err(validationFailed(findings));
    return ok({
      quiz,
      chapterName,
      modelIds,
      publishFindings: checkQuizRefs(quiz, { models }, 'publish'),
    });
  }

  /**
   * R43 order after VALIDATION_FAILED: MODEL_NOT_PUBLISHED (only when the quiz is or becomes published; params.models
   * `{ id, name }`, as chapters) → AREA_NOT_FOUND (always, QZ-024). null = nothing refuses the write.
   */
  private async publicationError(
    quiz: Quiz,
    findings: readonly Finding[],
    published: boolean,
  ): Promise<AppError | null> {
    const notPublished = findings.filter((f) => f.code === 'MODEL_NOT_PUBLISHED');
    if (published && notPublished.length > 0) {
      const ids = [
        ...new Set(
          notPublished.flatMap((f) => {
            const q = quiz.questions[Number(f.params?.['question']) - 1];
            return q?.type === 'TEXTURE_CLICK' ? [q.modelId] : [];
          }),
        ),
      ];
      const names = await this.models.getModelNames(ids);
      return {
        code: 'MODEL_NOT_PUBLISHED',
        params: { models: ids.map((id) => ({ id, name: names.get(id) ?? null })) },
        errors: toErrors(notPublished),
      };
    }
    const areas = findings.filter((f) => f.code === 'AREA_NOT_FOUND');
    return areas.length > 0 ? { code: 'AREA_NOT_FOUND', errors: toErrors(areas) } : null;
  }

  /** The QZ-031 race guard (CHAPTER_GUARDS_COLLECTION): a deleted chapter refuses the link in this transaction. */
  private async touchChapter(session: ClientSession, chapterId: string): Promise<void> {
    const guard = await this.guards.findOneAndUpdate(
      { _id: chapterId },
      { $set: { touched: new Date() } },
      { session, upsert: true, returnDocument: 'after' },
    );
    if (guard?.deleted === true) throw new TransactionAbort(validationFailed([CHAPTER_NOT_FOUND]));
  }

  /**
   * One versioned write: inside a transaction, re-read the quiz, let `change` write it conditionally on the expected
   * version and publish its events; a version mismatch aborts with 409 VERSION_CONFLICT, a vanished quiz with 404.
   */
  private async write(
    id: string,
    expected: number,
    change: (session: ClientSession, before: QuizDocument) => Promise<QuizDocument>,
  ): Promise<Result<QuizDocument, AppError>> {
    return transact(this.mongo, async (session) => {
      const before = await this.collection.findOne({ _id: id }, { session });
      if (before === null) throw new TransactionAbort({ code: 'NOT_FOUND' });
      if (before.version !== expected) throw new TransactionAbort(versionProblem(before));
      return change(session, before);
    });
  }

  /** `$set` + version +1, conditional on the version read in this transaction (a concurrent writer conflicts). */
  private async conditionalSet(
    session: ClientSession,
    before: QuizDocument,
    set: Partial<QuizDocument>,
    keepUpdated = false,
  ): Promise<QuizDocument> {
    const after = await this.collection.findOneAndUpdate(
      { _id: before._id, version: before.version },
      {
        $set: { ...set, ...(keepUpdated ? {} : { updated: new Date() }), ...lastSave(before.version + 1) },
        $inc: { version: 1 },
      },
      { session, returnDocument: 'after' },
    );
    if (after === null) throw new TransactionAbort(await this.conflictOrMissing(before._id, session));
    return after;
  }

  private async conflictOrMissing(id: string, session?: ClientSession): Promise<AppError> {
    const now = await this.collection.findOne({ _id: id }, session === undefined ? {} : { session });
    return versionProblem(now);
  }

  private emit<K extends EventType>(
    session: ClientSession,
    type: K,
    doc: QuizDocument,
    data: NoInfer<EventData<K>>,
  ): Promise<unknown> {
    return this.events.publish(session, {
      type,
      version: EVENT_VERSION,
      aggregate: { type: 'quiz', id: doc._id },
      data,
    } as EventInput); // the parameters pair the type with its data
  }

  /** AUD-001: successful writes with entity type, id and name (never questions or the key, AUD-003). */
  private audited(action: string, doc: QuizDocument): void {
    this.audit.record({ action, outcome: 'success', entity: { type: 'quiz', id: doc._id, name: doc.name } });
  }
}

// ------------------------------------------------------------------------------------------------------------ pure

/** The stored fields of a prepared quiz. */
function stored(
  p: Prepared,
): Omit<
  QuizDocument,
  '_id' | 'state' | 'ownerId' | 'creatorId' | 'creatorName' | 'creatorNameKey' | 'created' | 'updated' | 'version'
> {
  const q = p.quiz;
  return {
    name: q.name,
    nameKey: normalizeSearchText(q.name),
    description: q.description,
    chapterId: q.chapterId,
    chapterName: p.chapterName,
    timeLimit: q.timeLimit,
    maxAttempts: q.maxAttempts,
    showCorrectAnswers: q.showCorrectAnswers,
    passPercent: passPercentOf(q.passPercent),
    dueAt: q.dueAt ? new Date(q.dueAt) : null,
    closeAfterDue: q.closeAfterDue === true,
    questions: [...q.questions],
    modelIds: p.modelIds,
    questionCount: q.questions.length,
    maxScore: maxScore(q),
    hasTextureQuestion: p.modelIds.length > 0,
  };
}

/** docs/events.md: ids, names, state, owner, chapter and version – never questions, texts or the key (T-B3-06, S11). */
export const changeData = (doc: QuizDocument) => ({
  quizId: doc._id,
  name: doc.name,
  state: doc.state,
  ownerId: doc.ownerId,
  chapterId: doc.chapterId,
  version: doc.version,
});
export const modelsData = (doc: QuizDocument) => ({
  quizId: doc._id,
  name: doc.name,
  state: doc.state,
  modelIds: doc.modelIds,
  version: doc.version,
});

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
