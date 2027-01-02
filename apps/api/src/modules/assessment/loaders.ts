import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import type { MongoClient } from 'mongodb';
import {
  KIT_MONGO,
  ProblemException,
  type Principal,
  type ResourceFacts,
  type ResourceLoader,
} from '@mish/service-kit';
import { attemptFacts } from './access';
import { ATTEMPTS_COLLECTION, idSchema, type AttemptDocument } from './attempt';
import { QuizzesForAssessment, type QuizForAttempt } from './ports';
import { ResultsService } from './results.service';

// checkOrder step "load" (AUTH-021) for the assessment routes. Each loader reads only an id (path, query or the one
// body field that names the object) and states the facts the matrix needs; validation of the rest comes after the
// guard.

function idOf(raw: unknown, where: { readonly parameter: string } | { readonly pointer: string }): string {
  const id = idSchema.safeParse(raw);
  if (!id.success) throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ ...where, code: 'PATTERN' }] });
  return id.data;
}

/**
 * startQuizAttempt: the quiz from `quizzes` (QuizzesForAssessment) and the facts of `quiz.take` (published,
 * chapter-access). A quiz the caller may not see (a draft or a quiz of an ungranted chapter for a student) is "not
 * found" (404, D7; main 30. 11. decision 1): the port answers null for it. A teacher who can see a foreign draft
 * (Q10 A) is then refused by the matrix (403). The quizId is the one body field read here; the body is validated after
 * the guard (ZodBody).
 */
@Injectable()
export class QuizTakeLoader implements ResourceLoader {
  constructor(private readonly quizzes: QuizzesForAssessment) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const body = request.body as { quizId?: unknown } | undefined;
    const quizId = idOf(body?.quizId, { pointer: '/quizId' });
    const quiz = await this.quizzes.getQuizForAttempt(quizId, principal);
    return quiz === null ? undefined : takeFacts(quiz);
  }
}

/**
 * startQuizTrial and scoreQuizTrial: the quiz as the trial reads it and the facts of `quiz.try-own` / `quiz.try-others`.
 * The guard refuses a student before this (she has no cell of either action).
 */
@Injectable()
export class QuizTrialLoader implements ResourceLoader {
  constructor(private readonly quizzes: QuizzesForAssessment) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const body = request.body as { quizId?: unknown } | undefined;
    const quizId = idOf(body?.quizId, { pointer: '/quizId' });
    const quiz = await this.quizzes.getQuizForAttempt(quizId, principal, { anyModel: true });
    return quiz === null ? undefined : takeFacts(quiz);
  }
}

/** The matrix facts of a quiz as the port gives it. */
function takeFacts(quiz: QuizForAttempt): ResourceFacts {
  return {
    entity: quiz,
    ownerId: quiz.ownerId,
    conditions: {
      published: quiz.state === 'published',
      draft: quiz.state === 'draft',
      'chapter-access': quiz.chapterAccess,
    },
    audit: { type: 'quiz', id: quiz.quizId, name: quiz.name },
  };
}

/** /attempts/{attemptId}/**: the attempt; a foreign one is 404 for every role (attempt.access-others, S6). */
@Injectable()
export class AttemptLoader implements ResourceLoader {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {}

  async load(request: Request): Promise<ResourceFacts | undefined> {
    const id = idOf(request.params['attemptId'], { parameter: 'attemptId' });
    const doc = await this.mongo.db().collection<AttemptDocument>(ATTEMPTS_COLLECTION).findOne({ _id: id });
    return doc === null ? undefined : attemptFacts(doc);
  }
}

/** getQuizResultSummary: self and quiz-owner. */
@Injectable()
export class ResultLoader implements ResourceLoader {
  constructor(private readonly results: ResultsService) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idOf(request.params['resultId'], { parameter: 'resultId' });
    const doc = await this.results.get(id);
    return doc === null ? undefined : this.results.factsOf(doc, principal, false);
  }
}

/** getQuizResult: also show-correct-answers (the quiz's setting now, R47), which decides the reveal. */
@Injectable()
export class ResultDetailLoader implements ResourceLoader {
  constructor(private readonly results: ResultsService) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idOf(request.params['resultId'], { parameter: 'resultId' });
    const doc = await this.results.get(id);
    return doc === null ? undefined : this.results.factsOf(doc, principal, true);
  }
}

/**
 * getQuizResultsOverview: the quiz named in the query, known from the owner projection or from its results; its
 * `quiz-owner` fact from the projection. A quiz nobody has heard of is 404.
 */
@Injectable()
export class QuizResultsLoader implements ResourceLoader {
  constructor(private readonly results: ResultsService) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const quizId = idOf(request.query['quizId'], { parameter: 'quizId' });
    if (!(await this.results.quizKnown(quizId))) return undefined;
    const owner = await this.results.ownerOf(quizId);
    return {
      entity: quizId,
      conditions: { 'quiz-owner': owner !== null && owner === principal.sub },
      audit: { type: 'quiz', id: quizId },
    };
  }
}
