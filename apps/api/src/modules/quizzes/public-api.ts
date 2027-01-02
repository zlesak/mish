import { Inject, Injectable } from '@nestjs/common';
import type { Finding, Question, Quiz } from '@mish/quiz-core';
import { checkQuizRefs } from '@mish/quiz-core';
import type { ModelRef } from '@mish/quiz-core/attempt';
import { decide, KIT_MATRIX, type PermissionMatrix, type Principal, type ResourceFacts } from '@mish/service-kit';
import { ChaptersPublicApi } from '../chapters';
import { ModelsPublicApi } from '../models';
import { hasChapterAccess, quizFacts } from './access';
import { idSchema, toCoreQuiz, type PublicationState, type QuizDocument } from './quiz';
import { QuizzesService } from './quizzes.service';
import { TimeExceptionsService } from './time-exceptions.service';

/**
 * A quiz as `assessment` starts an attempt from it (ADR 0006 R41–R44, M3-5). SERVER MEMORY ONLY: `quiz` carries the
 * answer key and goes into `snapshotForAttempt`; nothing of it may be serialized to a client except through the
 * quiz-core student shape and `resultView` (S1).
 */
export interface QuizForAttempt {
  readonly quizId: string;
  readonly name: string;
  readonly state: PublicationState;
  /** Matrix condition chapter-access: a quiz without a chapter = true (Q11 A), else ChaptersPublicApi.filterReadable. */
  readonly chapterAccess: boolean;
  readonly chapterId: string | null;
  readonly chapterName: string | null;
  readonly ownerId: string | null;
  readonly version: number;
  /** The normalized, valid quiz WITH the key (timeLimit, maxAttempts, showCorrectAnswers inside). */
  readonly quiz: Quiz;
  /**
   * modelId → ModelRef (getModelForQuiz files/version/textures + getAreas areas) for PUBLISHED models only, filled only
   * for a published quiz (a trial asks for every model, `anyModel`). A missing model makes snapshotForAttempt report MODEL_NOT_FOUND → QUIZ_NEEDS_REPAIR (QZ-043).
   */
  readonly models: ReadonlyMap<string, ModelRef>;
  /** checkQuizRefs(quiz, current models, 'publish'): non-empty → the quiz needs repair (R43). */
  readonly issues: readonly Finding[];
}

/** The current settings of a quiz for showing results (R47 "at display time"); a deleted quiz is absent. */
export interface QuizSettings {
  readonly name: string;
  readonly state: PublicationState;
  readonly ownerId: string | null;
  readonly chapterId: string | null;
  readonly chapterName: string | null;
  readonly showCorrectAnswers: boolean;
}

/** QZ-094: the quiz's chapter now and, by question, the subchapter each question names in it. */
export interface QuizTextPlaces {
  readonly chapterId: string;
  readonly subchapters: ReadonlyMap<string, string>;
}

/** Bound of getQuizSettings (one `$in` query). */
export const QUIZ_SETTINGS_LIMIT = 1000;

/**
 * Public API of `quizzes` for `assessment` (AR-03, M3-5). No HTTP. `getQuizForAttempt` authorizes like
 * getQuizSummary (a quiz the principal may not see is null, D7); the other methods read without authorization and,
 * but for `currentQuestions`, return no questions.
 */
export abstract class QuizzesPublicApi {
  /** Loader facts (startQuizAttempt, `quiz.take`): owner, published, draft, chapter-access. undefined = no such quiz. */
  abstract quizFacts(quizId: string, principal: Principal): Promise<ResourceFacts | undefined>;
  /**
   * null = no such quiz, or the principal may not see it (getQuizSummary would answer 404). Seeing is not taking: a
   * teacher also gets a DRAFT (Q10 A) with its key. The caller MUST decide `quiz.take` (published + chapter-access,
   * permissions.yaml) over the facts of the same read (quizFacts / its loader) before using `quiz`; never start an
   * attempt from the result alone.
   */
  abstract getQuizForAttempt(
    quizId: string,
    principal: Principal,
    options?: { readonly anyModel?: boolean },
  ): Promise<QuizForAttempt | null>;
  /**
   * The current questions WITH the key, without authorization: the results overview only compares them with what
   * students answered (ASM-080). SERVER MEMORY ONLY, as `QuizForAttempt.quiz`. null = the quiz was deleted.
   */
  abstract currentQuestions(quizId: string): Promise<readonly Question[] | null>;
  /** The current `showCorrectAnswers` (R47); null = the quiz was deleted (use the attempt's snapshot). */
  abstract showCorrectAnswers(quizId: string): Promise<boolean | null>;
  /** The quiz's date right now (QZ-093: a result is late by it); null = none, undefined = the quiz was deleted. */
  abstract dueDate(quizId: string): Promise<Date | null | undefined>;
  /** QZ-094, without authorization; null = the quiz was deleted, has no chapter or names no place. */
  abstract textPlaces(quizId: string): Promise<QuizTextPlaces | null>;
  /**
   * QZ-095: the limit in minutes of an attempt `sub` would start now on a quiz with the limit `timeLimit`; 0 = none.
   */
  abstract timeLimitFor(quizId: string, sub: string, timeLimit: number): Promise<number>;
  /**
   * QZ-095: the caller's own limit where an exception gives her another one than the quiz has; null otherwise, and for
   * a quiz she may not see (getQuizSummary).
   */
  abstract ownTimeLimit(quizId: string, principal: Principal): Promise<number | null>;
  /** The user's erasure (#110): the exceptions that name `sub`. */
  abstract erase(sub: string): Promise<void>;
  /** Settings of up to QUIZ_SETTINGS_LIMIT quizzes; deleted ones are absent. More ids is a programming error (throws). */
  abstract getQuizSettings(quizIds: readonly string[]): Promise<ReadonlyMap<string, QuizSettings>>;
}

const SETTINGS_PROJECTION = {
  name: 1,
  state: 1,
  ownerId: 1,
  chapterId: 1,
  chapterName: 1,
  showCorrectAnswers: 1,
} as const;

@Injectable()
export class QuizzesPublicApiImpl extends QuizzesPublicApi {
  constructor(
    private readonly quizzes: QuizzesService,
    private readonly chapters: ChaptersPublicApi,
    private readonly models: ModelsPublicApi,
    private readonly exceptions: TimeExceptionsService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {
    super();
  }

  private async load(quizId: string): Promise<QuizDocument | null> {
    return idSchema.safeParse(quizId).success ? this.quizzes.get(quizId) : null;
  }

  async quizFacts(quizId: string, principal: Principal): Promise<ResourceFacts | undefined> {
    const doc = await this.load(quizId);
    if (doc === null) return undefined;
    const facts = quizFacts(doc, await hasChapterAccess(doc, principal, this.chapters));
    // The entity of the guard's facts is the handler's; this one leaves the module, so it carries no questions.
    return { ...facts, entity: { id: doc._id, state: doc.state } };
  }

  async getQuizForAttempt(
    quizId: string,
    principal: Principal,
    { anyModel = false }: { readonly anyModel?: boolean } = {},
  ): Promise<QuizForAttempt | null> {
    const doc = await this.load(quizId);
    if (doc === null) return null;
    const chapterAccess = await hasChapterAccess(doc, principal, this.chapters);
    if (!this.sees(principal, doc, chapterAccess)) return null;
    const quiz = toCoreQuiz(doc);
    const refs = await this.quizzes.modelRefs(doc.modelIds);
    const models = new Map<string, ModelRef>();
    if (doc.state === 'published' || anyModel) {
      for (const [id, ref] of refs) {
        if (!ref.published && !anyModel) continue;
        const files = await this.models.getModelForQuiz(id);
        if (files === null) continue;
        models.set(id, { fileId: files.fileId, version: files.version, textures: files.textures, areas: ref.areas });
      }
    }
    return {
      quizId: doc._id,
      name: doc.name,
      state: doc.state,
      chapterAccess,
      chapterId: doc.chapterId,
      chapterName: doc.chapterName,
      ownerId: doc.ownerId,
      version: doc.version,
      quiz,
      models,
      issues: checkQuizRefs(quiz, { models: refs }, 'publish'),
    };
  }

  /** The access of getQuizSummary (D7). */
  private sees(principal: Principal, doc: QuizDocument, chapterAccess: boolean): boolean {
    const actions = this.matrix.operations.get('getQuizSummary');
    if (actions === undefined) throw new Error('getQuizSummary is not in the permission matrix');
    return decide(this.matrix, actions, principal, quizFacts(doc, chapterAccess)).ok;
  }

  timeLimitFor(quizId: string, sub: string, timeLimit: number): Promise<number> {
    return this.exceptions.timeLimitFor(quizId, sub, timeLimit);
  }

  async ownTimeLimit(quizId: string, principal: Principal): Promise<number | null> {
    const doc = await this.load(quizId);
    if (doc === null) return null;
    const own = await this.exceptions.timeLimitFor(doc._id, principal.sub, doc.timeLimit);
    if (own === doc.timeLimit) return null;
    return this.sees(principal, doc, await hasChapterAccess(doc, principal, this.chapters)) ? own : null;
  }

  erase(sub: string): Promise<void> {
    return this.exceptions.erase(sub);
  }

  async currentQuestions(quizId: string): Promise<readonly Question[] | null> {
    const doc = await this.load(quizId);
    return doc === null ? null : toCoreQuiz(doc).questions;
  }

  async showCorrectAnswers(quizId: string): Promise<boolean | null> {
    if (!idSchema.safeParse(quizId).success) return null;
    const doc = await this.quizzes.collection.findOne({ _id: quizId }, { projection: { showCorrectAnswers: 1 } });
    return doc === null ? null : doc.showCorrectAnswers;
  }

  async dueDate(quizId: string): Promise<Date | null | undefined> {
    if (!idSchema.safeParse(quizId).success) return undefined;
    const doc = await this.quizzes.collection.findOne({ _id: quizId }, { projection: { dueAt: 1 } });
    return doc === null ? undefined : (doc.dueAt ?? null);
  }

  async textPlaces(quizId: string): Promise<QuizTextPlaces | null> {
    if (!idSchema.safeParse(quizId).success) return null;
    const doc = await this.quizzes.collection.findOne(
      { _id: quizId },
      { projection: { chapterId: 1, 'questions.questionId': 1, 'questions.subchapterId': 1 } },
    );
    if (doc === null || doc.chapterId === null) return null;
    const subchapters = new Map(
      doc.questions.flatMap((q) => (q.subchapterId ? [[q.questionId, q.subchapterId] as const] : [])),
    );
    return subchapters.size === 0 ? null : { chapterId: doc.chapterId, subchapters };
  }

  async getQuizSettings(quizIds: readonly string[]): Promise<ReadonlyMap<string, QuizSettings>> {
    const unique = [...new Set(quizIds)].filter((id) => idSchema.safeParse(id).success);
    if (unique.length > QUIZ_SETTINGS_LIMIT)
      throw new Error(`getQuizSettings takes at most ${QUIZ_SETTINGS_LIMIT} ids`);
    if (unique.length === 0) return new Map();
    const docs = await this.quizzes.collection
      .find({ _id: { $in: unique } }, { projection: SETTINGS_PROJECTION })
      .toArray();
    return new Map(
      docs.map((d) => [
        d._id,
        {
          name: d.name,
          state: d.state,
          ownerId: d.ownerId,
          chapterId: d.chapterId,
          chapterName: d.chapterName,
          showCorrectAnswers: d.showCorrectAnswers,
        },
      ]),
    );
  }
}
