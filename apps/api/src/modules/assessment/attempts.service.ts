import { randomInt, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import type { ClientSession, Collection, MongoClient } from 'mongodb';
import {
  err,
  isDuplicateKey,
  JobQueue,
  KIT_LOGGER,
  KIT_MONGO,
  LearningEventPublisher,
  ok,
  QueueWorker,
  type AppError,
  type JobContext,
  type Logger,
  type PendingFilter,
  type Principal,
  type Result,
  withTransaction,
} from '@mish/service-kit';
import { isValidId, passPercentOf, sameAnswer, type Answer } from '@mish/quiz-core';
import {
  checkAnswer,
  createAttemptPlan,
  snapshotForAttempt,
  toStudentQuestions,
  type Rng,
} from '@mish/quiz-core/attempt';
import { grade, type SubmittedAnswer } from '@mish/quiz-core/grading';
import { normalizeSearchText } from '@mish/content';
import { UsersPublicApi } from '../users';
import { attemptReadFilter } from './access';
import {
  copyAnswer,
  ATTEMPT_WRITE_LIMIT,
  ATTEMPTS_COLLECTION,
  RESULTS_COLLECTION,
  timingOf,
  toAttemptView,
  toMyAttempt,
  toSummary,
  type AnswerSave,
  type AttemptDocument,
  type AttemptSubmit,
  type ResultDocument,
  type SavedAnswerDoc,
} from './attempt';
import { attemptedRecord, completionRecord, isLearner, type LearnerMark } from './learning';
import { QuizzesForAssessment, type QuizForAttempt } from './ports';
import { acceptsWrites, ASSESSMENT_CLOCK, closesAt, deadlineOf, type Clock } from './time';

/** Bound of the listMyAttempts read (one running attempt per quiz, so far below it in practice). */
const MY_ATTEMPTS_SCAN = 200;

/** Queue kind of the close job (R44: runAt = deadline + tolerance). */
export const ATTEMPT_CLOSE_JOB = 'assessment.attempt-close';

/**
 * R41: the plan comes from a CSPRNG whose state nobody outside the server knows –
 * never a generator seeded from attemptId or anything else a response carries. The plan is stored, so no seed is kept.
 */
export const cryptoRng: Rng = () => randomInt(2 ** 32) / 2 ** 32;

/** How a close happens: the student's submission with its final answers, or the server after the deadline. */
type CloseHow = { readonly mode: 'submit'; readonly final: ReadonlyMap<string, Answer> } | { readonly mode: 'expire' };

export interface Closed {
  readonly result: ResultDocument;
  /** false = the attempt was closed already (a repeated or late submission gets the existing result, ASM-020). */
  readonly created: boolean;
}

/** `notCounted`: questions whose answer in the submission the result does not hold; absent when it took them all. */
export interface Submitted extends Closed {
  readonly notCounted?: readonly string[];
}

const answerInvalid = (errors: AppError['errors']): AppError => ({ code: 'ANSWER_INVALID', errors });

/** What a save of one answer came to (the contract's AnswerSaved without the server's time). */
interface SavedWrite {
  questionId: string;
  savedSeq: number;
  stored: boolean;
  /** What is stored, where it is not what was sent. */
  storedAnswer?: Answer;
  doc: AttemptDocument;
  now: Date;
}

/**
 * Attempts (ADR 0006 R44, R48): start, state, per-question saves, submission and the close after the deadline.
 * Every state change is one conditional write on `state: in-progress`; the close and the result commit in one
 * transaction, so whichever of submission, close job and lazy close comes first wins and the others find the result
 * (ASM-020, ASM-021). Nothing here deletes an attempt or an answer (ASM-008 cancelled). Answers and the key are never
 * logged (AUD-003, S11): log lines carry ids only.
 */
@Injectable()
export class AttemptsService implements OnModuleInit {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(ASSESSMENT_CLOCK) private readonly clock: Clock,
    private readonly queue: JobQueue,
    private readonly worker: QueueWorker,
    private readonly users: UsersPublicApi,
    private readonly quizzes: QuizzesForAssessment,
    // ADR 0008 R72: learning events go through the kit's publisher, which the global `analytics` module provides in
    // the app. Optional only so module tests that never look at analytics need not provide it; absent = no records.
    @Optional() private readonly learning?: LearningEventPublisher,
  ) {}

  onModuleInit(): void {
    // Idempotent and cheap (one conditional transition); a few retries cover a Mongo hiccup, and the lazy close on
    // every access covers a dead-lettered job (R44).
    this.worker.register<{ attemptId: string }>(ATTEMPT_CLOSE_JOB, (job) => this.runCloseJob(job), {
      concurrency: 4,
      maxAttempts: 5,
      timeoutMs: 60_000,
      backoffBaseMs: 2_000,
    });
  }

  private attempts(client: MongoClient = this.mongo): Collection<AttemptDocument> {
    return client.db().collection<AttemptDocument>(ATTEMPTS_COLLECTION);
  }

  private results(client: MongoClient = this.mongo): Collection<ResultDocument> {
    return client.db().collection<ResultDocument>(RESULTS_COLLECTION);
  }

  // ------------------------------------------------------------------------------------------------------------ start

  /**
   * startQuizAttempt (ASM-001…005, ASM-049, R43): the running attempt (200, deadline unchanged) or a new one (201) with
   * a fresh snapshot (key, areas, model versions) and a CSPRNG plan. Concurrent starts create one attempt: the partial
   * unique index "one in-progress per (user, quiz)" and the unique (user, quiz, number) index refuse the second insert,
   * which then returns the winner's attempt. `maxAttempts` counts every attempt, the running one included.
   */
  async start(
    quiz: QuizForAttempt,
    principal: Principal,
  ): Promise<Result<{ attempt: AttemptDocument; created: boolean }, AppError>> {
    for (let round = 0; round < 3; round++) {
      const running = await this.runningOf(principal.sub, quiz.quizId);
      if (running !== null) return ok({ attempt: running, created: false });

      // QZ-093: a closing date refuses only a new attempt, by the server's clock.
      const { dueAt = null, closeAfterDue } = quiz.quiz;
      const due = dueAt === null ? null : new Date(dueAt);
      if (due !== null && closeAfterDue === true && this.clock().getTime() > due.getTime()) {
        return err({ code: 'QUIZ_PAST_DUE', params: { dueAt } });
      }

      const used = await this.attempts().countDocuments({ userId: principal.sub, quizId: quiz.quizId });
      const max = quiz.quiz.maxAttempts;
      if (max !== null && used >= max) return err({ code: 'ATTEMPT_LIMIT_REACHED', params: { maxAttempts: max } });
      // R43: a quiz whose question no longer fits its model cannot start. The findings stay with the teacher (Kontrola,
      // detail): a pointer into the key is none of the student's business.
      if (quiz.issues.length > 0) return err({ code: 'QUIZ_NEEDS_REPAIR' });
      const snap = snapshotForAttempt(quiz.quiz, quiz.models);
      if (!snap.ok) return err({ code: 'QUIZ_NEEDS_REPAIR' });

      // QZ-095: the exception valid now is this attempt's for good.
      const timeLimit = await this.quizzes.timeLimitFor(quiz.quizId, principal.sub, quiz.quiz.timeLimit);
      const now = this.clock();
      const deadline = deadlineOf(now, timeLimit);
      const doc: AttemptDocument & LearnerMark = {
        _id: randomUUID(),
        userId: principal.sub,
        quizId: quiz.quizId,
        number: used + 1,
        state: 'in-progress',
        startedAt: now,
        deadline,
        timeLimit,
        maxAttempts: max,
        showCorrectAnswers: quiz.quiz.showCorrectAnswers,
        passPercent: passPercentOf(quiz.quiz.passPercent),
        quizName: quiz.name,
        dueAt: due,
        chapterId: quiz.chapterId,
        chapterName: quiz.chapterName,
        snapshot: snap.snapshot,
        plan: createAttemptPlan(snap.snapshot, cryptoRng),
        answers: {},
        writeCount: 0,
        resultId: null,
        endedAt: null,
        // AN-012, decided now: the close job that may end the attempt has no principal.
        learner: isLearner(principal),
      };
      try {
        await withTransaction(this.mongo, async (session) => {
          await this.attempts().insertOne(doc, { session });
          // ASM-066, AN-014: in the transaction of the insert (a resumed attempt, 200, never gets here); before the
          // close job, so a failing enqueue takes the record back with the attempt.
          if (doc.learner === true && this.learning !== undefined) {
            await this.learning.record(principal.sub, attemptedRecord(doc), { session });
          }
          const at = closesAt(deadline);
          if (at !== null) {
            await this.queue.enqueue(
              { kind: ATTEMPT_CLOSE_JOB, payload: { attemptId: doc._id }, runAt: at },
              { session },
            );
          }
        });
        return ok({ attempt: doc, created: true });
      } catch (e) {
        if (!isDuplicateKey(e)) throw e;
        // Another start won (same running slot or the same number); loop: its attempt is the running one now.
      }
    }
    throw new Error('attempt start did not settle after concurrent starts');
  }

  private async runningOf(userId: string, quizId: string): Promise<AttemptDocument | null> {
    const running = await this.attempts().findOne({ userId, quizId, state: 'in-progress' });
    if (running === null) return null;
    const current = await this.current(running);
    return current.state === 'in-progress' ? current : null;
  }

  // ------------------------------------------------------------------------------------------------------------ reads

  /**
   * The attempt as of now (ASM-048 lazy close): an in-progress attempt past `deadline + tolerance` is closed from its
   * saved answers before anyone reads it, so a dead close job never leaves an attempt open.
   */
  async current(doc: AttemptDocument): Promise<AttemptDocument> {
    if (doc.state !== 'in-progress' || acceptsWrites(doc.deadline, this.clock())) return doc;
    await this.closeAttempt(doc._id, { mode: 'expire' });
    return (await this.attempts().findOne({ _id: doc._id })) ?? doc;
  }

  async view(doc: AttemptDocument) {
    const current = await this.current(doc);
    const used = await this.attempts().countDocuments({ userId: current.userId, quizId: current.quizId });
    return toAttemptView(current, toStudentQuestions(current.snapshot, current.plan), used, this.clock());
  }

  /**
   * getQuizAttemptState (R48, ASM-058): own attempts only (the filter is `self`), regardless of whether the caller can
   * still see the quiz – a running attempt of an unpublished or deleted quiz must stay reachable.
   */
  async state(quizId: string, filter: PendingFilter, principal: Principal) {
    // QZ-095: the caller's own limit of a new attempt, where it differs from the quiz's.
    const own = await this.quizzes.ownTimeLimit(quizId, principal);
    return { ...(await this.attemptsOf(quizId, filter, principal)), ...(own !== null && { ownTimeLimit: own }) };
  }

  private async attemptsOf(quizId: string, filter: PendingFilter, principal: Principal) {
    const access = attemptReadFilter(filter, principal);
    const empty = { quizId, attemptsUsed: 0, maxAttempts: null, running: null };
    if (access === null) return empty;
    const where = { $and: [access, { quizId }] };
    const latest = await this.attempts().find(where).sort({ number: -1 }).limit(1).next();
    if (latest === null) return empty;
    const runningDoc = await this.attempts().findOne({ $and: [access, { quizId, state: 'in-progress' as const }] });
    const running = runningDoc === null ? null : await this.current(runningDoc);
    const used = await this.attempts().countDocuments(where);
    return {
      quizId,
      attemptsUsed: used,
      maxAttempts: latest.maxAttempts,
      running: running !== null && running.state === 'in-progress' ? toSummary(running, this.clock()) : null,
    };
  }

  /**
   * listMyAttempts (ASM-065, R55): the caller's own running attempts across quizzes, earlier deadline first and the ones
   * without a limit last. The filter is `self` and the query ALWAYS carries the caller's `sub`, whatever the filter
   * says: another user's attempt is returned to nobody, the admin included (like attempt.access-others). An attempt
   * past the tolerance is closed on reading (`current`, ASM-048) and left out. Like `state` it does not ask whether the
   * caller can still see the quiz (ASM-058). One user has at most one running attempt per quiz (attempts_running), so
   * the read is bounded by the number of quizzes; MY_ATTEMPTS_SCAN caps it anyway.
   */
  async listMine(filter: PendingFilter, principal: Principal, size: number) {
    const access = attemptReadFilter(filter, principal);
    if (access === null) return [];
    const docs = await this.attempts()
      .find({ $and: [access, { userId: principal.sub, state: 'in-progress' as const }] })
      .limit(MY_ATTEMPTS_SCAN)
      .toArray();
    const now = this.clock();
    const current = await Promise.all(docs.map((d) => this.current(d)));
    const running = current.filter((d) => d.state === 'in-progress' && d.userId === principal.sub);
    const key = (d: AttemptDocument) => (d.deadline === null ? Number.POSITIVE_INFINITY : d.deadline.getTime());
    running.sort((a, b) =>
      key(a) === key(b) ? a.startedAt.getTime() - b.startedAt.getTime() : key(a) < key(b) ? -1 : 1,
    );
    return running.slice(0, size).map((d) => toMyAttempt(d, now));
  }

  // ------------------------------------------------------------------------------------------------------------- save

  /**
   * saveAttemptAnswer (R48, ASM-047, ASM-054, ASM-057). Order: closed / past the tolerance → 409 ATTEMPT_CLOSED with
   * the result (closing it first, ASM-048); then the answer against the snapshot (422); then one conditional `$set`
   * that takes only a higher clientSeq and counts towards the R52 cap. A lower or equal clientSeq changes nothing and
   * answers with the saved seq and whether the stored answer is the one sent.
   */
  async save(loaded: AttemptDocument, questionId: string, body: AnswerSave): Promise<Result<SavedWrite, AppError>> {
    const doc = await this.current(loaded);
    if (doc.state !== 'in-progress') return err(closedProblem(doc));
    const check = isValidId(questionId)
      ? checkAnswer(doc.snapshot, doc.plan, questionId, body.answer)
      : ({ ok: false, finding: { pointer: '/questionId', code: 'QUESTION_UNKNOWN' } } as const);
    if (!check.ok) {
      return err(
        answerInvalid([
          check.finding.code === 'QUESTION_UNKNOWN'
            ? { parameter: 'questionId', code: 'QUESTION_UNKNOWN' }
            : { pointer: `/answer${check.finding.pointer}`, code: check.finding.code },
        ]),
      );
    }
    const now = this.clock();
    const path = `answers.${questionId}`;
    const saved: SavedAnswerDoc = { seq: body.clientSeq, answer: check.answer, savedAt: now };
    for (let round = 0; round < 3; round++) {
      // The time check of this write: read `now` once; past the tolerance the attempt is closed instead (ASM-047).
      if (!acceptsWrites(doc.deadline, now)) {
        const closed = await this.current(doc);
        return err(closedProblem(closed));
      }
      const res = await this.attempts().updateOne(
        {
          _id: doc._id,
          state: 'in-progress',
          writeCount: { $lt: ATTEMPT_WRITE_LIMIT },
          $or: [{ [path]: { $exists: false } }, { [`${path}.seq`]: { $lt: body.clientSeq } }],
        },
        { $set: { [path]: saved }, $inc: { writeCount: 1 } },
      );
      if (res.modifiedCount === 1) return ok({ questionId, savedSeq: body.clientSeq, stored: true, doc, now });
      const fresh = await this.attempts().findOne({ _id: doc._id });
      if (fresh === null) throw new Error('attempt vanished');
      if (fresh.state !== 'in-progress') return err(closedProblem(fresh));
      const stored = Object.hasOwn(fresh.answers, questionId) ? fresh.answers[questionId]! : undefined;
      if (stored !== undefined && stored.seq >= body.clientSeq) {
        const kept = copyAnswer(stored.answer);
        const other = isDeepStrictEqual(kept, check.answer) ? undefined : kept;
        return ok({ questionId, savedSeq: stored.seq, stored: !other, storedAnswer: other, doc: fresh, now });
      }
      if (fresh.writeCount >= ATTEMPT_WRITE_LIMIT) {
        return err(answerInvalid([{ pointer: '', code: 'ATTEMPT_WRITE_LIMIT', params: { max: ATTEMPT_WRITE_LIMIT } }]));
      }
      // A concurrent save of a lower seq in between: try again.
    }
    throw new Error('answer save did not settle');
  }

  savedView(r: SavedWrite) {
    const { questionId, savedSeq, stored, storedAnswer } = r;
    return { ...timingOf(r.doc, r.now), questionId, savedSeq, stored, ...(storedAnswer && { storedAnswer }) };
  }

  // ----------------------------------------------------------------------------------------------------------- submit

  /**
   * submitQuizAttempt (ASM-013, ASM-018…021, ASM-041, ASM-057). An attempt that is closed already (or past the
   * tolerance, closed here from its saved answers) returns its result and drops the new answers (200), naming those the
   * result does not hold (ASM-097): a repeated submission finds its own there. Otherwise the
   * final answers – each question at most once, each checked against the snapshot – override the saved ones regardless
   * of clientSeq, and the attempt is graded and closed in one transaction.
   */
  async submit(loaded: AttemptDocument, body: AttemptSubmit): Promise<Result<Submitted, AppError>> {
    const doc = await this.current(loaded);
    if (doc.state !== 'in-progress')
      return ok(this.dropped(doc, body, { result: await this.resultOf(doc), created: false }));
    const final = new Map<string, Answer>();
    const errors: NonNullable<AppError['errors']>[number][] = [];
    body.answers.forEach((a, i) => {
      if (errors.length > 0) return;
      if (final.has(a.questionId))
        return void errors.push({ pointer: `/answers/${i}/questionId`, code: 'QUESTION_DUPLICATE' });
      const check = isValidId(a.questionId)
        ? checkAnswer(doc.snapshot, doc.plan, a.questionId, a.answer)
        : ({ ok: false, finding: { pointer: '/questionId', code: 'QUESTION_UNKNOWN' } } as const);
      if (!check.ok) {
        return void errors.push(
          check.finding.code === 'QUESTION_UNKNOWN'
            ? { pointer: `/answers/${i}/questionId`, code: 'QUESTION_UNKNOWN' }
            : { pointer: `/answers/${i}/answer${check.finding.pointer}`, code: check.finding.code },
        );
      }
      final.set(a.questionId, check.answer);
    });
    if (errors.length > 0) return err(answerInvalid(errors));
    const closed = await this.closeAttempt(doc._id, { mode: 'submit', final });
    if (closed === null) throw new Error('submission found no attempt');
    return ok(closed.created && closed.result.completion === 'submitted' ? closed : this.dropped(doc, body, closed));
  }

  /** The attempt closed without this submission: which of its answers the result does not hold. */
  private dropped(doc: AttemptDocument, body: AttemptSubmit, closed: Closed): Submitted {
    const held = new Map(closed.result.items.map((i) => [i.questionId, i.answer]));
    const notCounted = body.answers.flatMap(({ questionId, answer }) => {
      if (!held.has(questionId)) return [];
      const check = checkAnswer(doc.snapshot, doc.plan, questionId, answer);
      return check.ok && sameAnswer(check.answer, held.get(questionId)) ? [] : [questionId];
    });
    return { ...closed, notCounted: [...new Set(notCounted)] };
  }

  async resultOf(doc: AttemptDocument): Promise<ResultDocument> {
    const result = await this.results().findOne({ attemptId: doc._id });
    if (result === null) throw new Error(`closed attempt ${doc._id} has no result`);
    return result;
  }

  // ------------------------------------------------------------------------------------------------------------ close

  private async runCloseJob(job: JobContext<{ attemptId: string }>): Promise<void> {
    const id = job.payload.attemptId;
    const doc = await this.attempts(job.client).findOne({ _id: id });
    if (doc === null || doc.state !== 'in-progress') return;
    const at = closesAt(doc.deadline);
    if (at === null) return;
    if (this.clock().getTime() <= at.getTime()) {
      // Ran early (another instance's clock): come back when it is due instead of failing the job.
      await this.queue.enqueue({
        kind: ATTEMPT_CLOSE_JOB,
        payload: { attemptId: id },
        runAt: new Date(at.getTime() + 1),
      });
      return;
    }
    const closed = await this.closeAttempt(id, { mode: 'expire' }, { client: job.client, fence: (s) => job.fence(s) });
    if (closed?.created === true) {
      this.logger.info({ 'event.dataset': 'mish.assessment', 'mish.attempt.id': id }, 'attempt closed after deadline');
    }
  }

  /**
   * The one way an attempt ends (ASM-021, ASM-046, ASM-048): in a transaction, read the attempt, grade the answers
   * (only questions with an answer go to `grade`, so the others are `unanswered`, R45), move `in-progress` →
   * `submitted|closed` with a conditional write and insert the result. A concurrent close conflicts on the attempt
   * document and is retried by the driver; it then finds the attempt closed and returns the existing result. A close
   * that is not due (`expire` within the tolerance) does nothing (null). A submission that arrives after the tolerance
   * closes as `expire` and its new answers are dropped (R44).
   */
  async closeAttempt(
    attemptId: string,
    how: CloseHow,
    opts: { readonly client?: MongoClient; readonly fence?: (session: ClientSession) => Promise<void> } = {},
  ): Promise<Closed | null> {
    const client = opts.client ?? this.mongo;
    const pre = await this.attempts(client).findOne({ _id: attemptId }, { projection: { userId: 1, quizId: 1 } });
    if (pre === null) return null;
    // Outside the transaction: the display name stored with the result, which sorts results by student (#91) and is shown
    // when the user cannot be looked up; never a reason to fail a close.
    // eslint-disable-next-line mish/no-dropped-rejection -- closed without a name, see above
    const userName = await this.users.displayName(pre.userId).catch(() => null);
    const quizDue = await this.quizzes.dueDate(pre.quizId);
    return withTransaction(client, async (session): Promise<Closed | null> => {
      const doc: (AttemptDocument & LearnerMark) | null = await this.attempts(client).findOne(
        { _id: attemptId },
        { session },
      );
      if (doc === null) return null;
      if (doc.state !== 'in-progress') {
        const existing = await this.results(client).findOne({ attemptId }, { session });
        if (existing === null) throw new Error(`closed attempt ${attemptId} has no result`);
        return { result: existing, created: false };
      }
      const now = this.clock();
      const inTime = acceptsWrites(doc.deadline, now);
      if (how.mode === 'expire' && inTime) return null;
      const submitted = how.mode === 'submit' && inTime;
      const answers: Record<string, SavedAnswerDoc> = { ...doc.answers };
      if (submitted) {
        for (const [questionId, answer] of how.final) {
          const prev = Object.hasOwn(answers, questionId) ? answers[questionId] : undefined;
          answers[questionId] = { seq: prev?.seq ?? 0, answer, savedAt: now };
        }
      }
      // Unsaved questions stay out of SubmittedAnswer[], otherwise "unanswered" would become "incorrect".
      const given: SubmittedAnswer[] = doc.snapshot.questions.flatMap((q) =>
        Object.hasOwn(answers, q.questionId)
          ? [{ questionId: q.questionId, answer: answers[q.questionId]!.answer }]
          : [],
      );
      const graded = grade(doc.snapshot, doc.plan, given);
      // ASM-095: by the date set now; an attempt the time limit ended was handed in when its time ran out.
      const dueAt = quizDue === undefined ? (doc.dueAt ?? null) : quizDue;
      const handedAt = doc.deadline !== null && doc.deadline < now ? doc.deadline : now;
      const result: ResultDocument = {
        _id: randomUUID(),
        quizId: doc.quizId,
        attemptId: doc._id,
        attemptNumber: doc.number,
        userId: doc.userId,
        userName,
        userNameKey: normalizeSearchText(userName ?? ''),
        name: doc.quizName,
        nameKey: normalizeSearchText(doc.quizName),
        chapterId: doc.chapterId,
        chapterName: doc.chapterName,
        completion: submitted ? 'submitted' : 'expired',
        maxScore: graded.maxScore,
        totalScore: graded.totalScore,
        percentage: graded.percentage,
        showCorrectAnswers: doc.showCorrectAnswers,
        passPercent: passPercentOf(doc.passPercent),
        items: [...graded.items],
        created: now,
        missedDueAt: dueAt !== null && handedAt > dueAt ? dueAt : null,
        // #383: the start's AN-012 decision, the same one that sends (or not) its learning records.
        learner: doc.learner === true,
      };
      const moved = await this.attempts(client).updateOne(
        { _id: doc._id, state: 'in-progress' },
        {
          $set: {
            state: submitted ? 'submitted' : 'closed',
            endedAt: now,
            resultId: result._id,
            ...(submitted ? { answers } : {}),
          },
        },
        { session },
      );
      if (moved.modifiedCount !== 1) throw new Error(`attempt ${doc._id} changed during its close`);
      // ASM-066, AN-013, AN-014: the one `completed` of the attempt, in the transaction that moves it out of
      // `in-progress` – a concurrent close conflicts on the attempt, retries, finds it closed and never gets here; a
      // failing result insert after it takes it back.
      if (doc.learner === true && this.learning !== undefined) {
        const viaSubmission = new Set(submitted ? how.final.keys() : []);
        await this.learning.record(doc.userId, completionRecord(doc, result, answers, viaSubmission), { session });
      }
      await this.results(client).insertOne(result, { session });
      if (opts.fence !== undefined) await opts.fence(session);
      return { result, created: true };
    });
  }
}

/** 409 ATTEMPT_CLOSED always names the result (ASM-048: the close happened before this answer). */
function closedProblem(doc: AttemptDocument): AppError {
  return { code: 'ATTEMPT_CLOSED', params: { resultId: doc.resultId } };
}
