import { Inject, Injectable } from '@nestjs/common';
import { ObjectId, type ClientSession, type Collection, type MongoClient } from 'mongodb';
import {
  err,
  KIT_AUDIT,
  KIT_MONGO,
  ok,
  transact,
  TransactionAbort,
  type AppError,
  type AuditLog,
  type Principal,
  type Result,
} from '@mish/service-kit';
import { grantGroupFields, otherGroupOwners } from '../../shared/grant-group';
import { QuizTargets } from './ports';
import { QUIZZES_COLLECTION, type QuizDocument } from './quiz';
import {
  allowanceFor,
  allowedMinutes,
  MAX_TIME_EXCEPTIONS,
  sameTarget,
  targetId,
  TIME_EXCEPTIONS_COLLECTION,
  type TimeExceptionEntry,
  type TimeExceptionInput,
  type TimeExceptionsDocument,
  type TimeExceptionView,
  type TimeTarget,
} from './time-exceptions';

const invalid = (pointer: string, code: string, params?: Record<string, number>): AppError => ({
  code: 'VALIDATION_FAILED',
  errors: [{ pointer, code, ...(params && { params }) }],
});

/**
 * The exceptions of a quiz (QZ-095). Who may read and change them is the guard's decision (whoever may edit the quiz);
 * here: whom the caller may name, and the audit (AUD-015).
 */
@Injectable()
export class TimeExceptionsService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly targets: QuizTargets,
  ) {}

  private get collection(): Collection<TimeExceptionsDocument> {
    return this.mongo.db().collection<TimeExceptionsDocument>(TIME_EXCEPTIONS_COLLECTION);
  }

  private async entries(quizId: string): Promise<readonly TimeExceptionEntry[]> {
    return (await this.collection.findOne({ _id: quizId }))?.entries ?? [];
  }

  async list(quizId: string, principal: Principal): Promise<{ elements: TimeExceptionView[] }> {
    const entries = await this.entries(quizId);
    const groupIds = entries.flatMap((e) => (e.target.type === 'group' ? [e.target.groupId] : []));
    const userIds = entries.flatMap((e) => (e.target.type === 'user' ? [e.target.userId] : []));
    const groups = groupIds.length === 0 ? new Map() : await this.targets.grantedGroups(groupIds);
    const ids = [...userIds, ...otherGroupOwners(groups, principal.sub)];
    const names = ids.length === 0 ? new Map<string, string>() : await this.targets.displayNames(ids);
    return {
      elements: entries.map((e) => ({
        id: e.id,
        target: e.target,
        allowance: e.allowance,
        ...(e.target.type === 'user'
          ? { userName: names.get(e.target.userId) ?? null }
          : grantGroupFields(groups.get(e.target.groupId), names, principal.sub)),
      })),
    };
  }

  /** Whom the caller may name: a group as for a chapter grant (CRS-019), a student as the search offers one. */
  private async refusedTarget(target: TimeTarget, principal: Principal): Promise<AppError | null> {
    if (target.type === 'group') {
      const group = await this.targets.grantableGroup(principal, target.groupId);
      return group === null ? invalid('/target/groupId', 'GROUP_NOT_FOUND') : null;
    }
    return (await this.targets.isStudent(target.userId)) ? null : invalid('/target/userId', 'STUDENT_NOT_FOUND');
  }

  /** One entry per target: setting it again changes its allowance. */
  async set(quiz: QuizDocument, input: TimeExceptionInput, principal: Principal): Promise<Result<void, AppError>> {
    if (quiz.timeLimit === 0) return err(invalid('', 'QUIZ_WITHOUT_TIME_LIMIT'));
    const refused = await this.refusedTarget(input.target, principal);
    if (refused !== null) return err(refused);
    const written = await transact(this.mongo, async (session) => {
      await this.hold(quiz._id, input.target, session);
      const entries = [...((await this.collection.findOne({ _id: quiz._id }, { session }))?.entries ?? [])];
      const at = entries.findIndex((e) => sameTarget(e.target, input.target));
      if (at < 0 && entries.length >= MAX_TIME_EXCEPTIONS) return null;
      if (entries[at]?.allowance === input.allowance) return { changed: false };
      const entry = { id: entries[at]?.id ?? new ObjectId().toHexString(), ...input };
      if (at < 0) entries.push(entry);
      else entries[at] = entry;
      await this.collection.updateOne({ _id: quiz._id }, { $set: { entries } }, { session, upsert: true });
      return { changed: true };
    });
    if (!written.ok) return written;
    if (written.value === null) return err(invalid('', 'TIME_EXCEPTION_LIMIT', { max: MAX_TIME_EXCEPTIONS }));
    if (written.value.changed) this.audited('time-exception-set', quiz._id, input.target);
    return ok(undefined);
  }

  /**
   * Both the quiz and a named group are written in the transaction of `set`, so a deletion of either conflicts with it:
   * no entry is left of a quiz or a group that went meanwhile. The quiz's version stays.
   */
  private async hold(quizId: string, target: TimeTarget, session: ClientSession): Promise<void> {
    const quiz = await this.mongo
      .db()
      .collection<QuizDocument>(QUIZZES_COLLECTION)
      .updateOne({ _id: quizId }, { $inc: { exceptionWrites: 1 } as never }, { session });
    if (quiz.matchedCount === 0) throw new TransactionAbort({ code: 'NOT_FOUND' });
    if (target.type === 'group' && !(await this.targets.holdGroup(target.groupId, session))) {
      throw new TransactionAbort(invalid('/target/groupId', 'GROUP_NOT_FOUND'));
    }
  }

  async remove(quizId: string, id: string): Promise<Result<void, AppError>> {
    const before = await this.collection.findOneAndUpdate(
      { _id: quizId, 'entries.id': id },
      { $pull: { entries: { id } } },
      { returnDocument: 'before' },
    );
    const entry = before?.entries.find((e) => e.id === id);
    if (entry === undefined) return err({ code: 'NOT_FOUND' });
    this.audited('time-exception-removed', quizId, entry.target);
    return ok(undefined);
  }

  /** The limit in minutes of an attempt `sub` would start now (0 = none). */
  async timeLimitFor(quizId: string, sub: string, timeLimit: number): Promise<number> {
    if (timeLimit === 0) return 0;
    const entries = await this.entries(quizId);
    if (entries.length === 0) return timeLimit;
    const groups = entries.some((e) => e.target.type === 'group') ? await this.targets.groupIdsOf(sub) : [];
    return allowedMinutes(timeLimit, allowanceFor(entries, sub, groups));
  }

  /** quiz id → the limit `sub` has at it, only where it differs from the quiz's: one read for a page of quizzes. */
  async ownLimits(
    quizzes: readonly Pick<QuizDocument, '_id' | 'timeLimit'>[],
    sub: string,
  ): Promise<ReadonlyMap<string, number>> {
    const limits = new Map(quizzes.filter((q) => q.timeLimit > 0).map((q) => [q._id, q.timeLimit]));
    const own = new Map<string, number>();
    if (limits.size === 0) return own;
    const docs = await this.collection.find({ _id: { $in: [...limits.keys()] } }).toArray();
    const named = docs.some((d) => d.entries.some((e) => e.target.type === 'group'));
    const groups = named ? await this.targets.groupIdsOf(sub) : [];
    for (const { _id, entries } of docs) {
      const limit = limits.get(_id)!;
      const minutes = allowedMinutes(limit, allowanceFor(entries, sub, groups));
      if (minutes !== limit) own.set(_id, minutes);
    }
    return own;
  }

  /** In the transaction that deletes the quiz. */
  async removeQuiz(quizId: string, session: ClientSession): Promise<void> {
    await this.collection.deleteOne({ _id: quizId }, { session });
  }

  /** The `GroupDeleted` consumer, in the relay's transaction. */
  async removeGroup(groupId: string, session: ClientSession): Promise<void> {
    await this.pull({ 'target.type': 'group', 'target.groupId': groupId }, session);
  }

  /** The user's erasure (#110). Idempotent. */
  async erase(sub: string): Promise<void> {
    await this.pull({ 'target.type': 'user', 'target.userId': sub });
  }

  /** Takes the entries of one target out of every quiz. */
  private async pull(match: Record<string, string>, session?: ClientSession): Promise<void> {
    await this.collection.updateMany(
      { entries: { $elemMatch: match } },
      { $pull: { entries: match } as never },
      session ? { session } : {},
    );
  }

  /** Ids only, never a name, the allowance or a reason (AUD-015). */
  private audited(action: string, quizId: string, target: TimeTarget): void {
    this.audit.record({
      action,
      outcome: 'success',
      entity: { type: 'quiz', id: quizId },
      target: { type: target.type, id: targetId(target) },
    });
  }
}
