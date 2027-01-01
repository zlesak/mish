import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO, type Principal } from '@mish/service-kit';
import { isPassed, passPercentOf } from '@mish/quiz-core';
import { ATTEMPTS_COLLECTION, RESULTS_COLLECTION, type AttemptDocument, type ResultDocument } from './attempt';
import { ASSESSMENT_CLOCK, TOLERANCE_MS, type Clock } from './time';
import { ResultsService } from './results.service';

/**
 * Public API of `assessment` for other modules (AR-03):
 * - the erasure hook: retention and erasure of results and attempts are decided with the data protection officer in
 *   M4 (#110, ADR 0006 R49). The interface exists now so the erasure operation has one place to call; until #110 lands
 *   it refuses loudly instead of half-erasing exam results. The learning events of attempts (ASM-066) are not erased
 *   here: they carry only the pseudonym and belong to `analytics`, whose own erasure (`AnalyticsPublicApi.erase`,
 *   AN-004) removes them, in the outbox too;
 * - `runningAttemptModelVersion` for the analytics ingest (AN-7).
 */
export abstract class AssessmentPublicApi {
  /** Erases the attempts and results of `sub` (#110). */
  abstract erase(sub: string): Promise<void>;
  /**
   * The model version frozen in `sub`'s running attempt of `quizId` (still accepting writes, ASM-047) when its snapshot
   * shows `modelId` with the texture `textureId`, otherwise `null`. The analytics ingest keeps a browser area pick in a
   * quiz only then and records the version the student saw (AN-044, ADR 0008 R77). Says nothing else.
   */
  abstract runningAttemptModelVersion(
    sub: string,
    quizId: string,
    modelId: string,
    textureId: string,
  ): Promise<number | null>;

  /**
   * AN-5: the matrix condition `quiz-owner` for `quiz.read-study-impact` (ADR 0008 R77): the quiz's current owner, after
   * its deletion the last one (the projection the overview uses, ADR 0006 R49). `null` = nobody has heard of the quiz
   * (no owner entry, no result); `ownerId: null` = known, without an owner.
   */
  abstract quizOwnership(quizId: string): Promise<{ readonly ownerId: string | null } | null>;

  /**
   * AN-6 (AN-032, R47, S8): for the caller's OWN results of the given attempts (`attempt` = the attempt number, as the
   * learning statement carries it), the texture questions of those whose result may show the correct answers, keyed by
   * quiz. The decision is the one `getQuizResult` makes (the result's own facts through the matrix action
   * `result.read-correct-answers`: the quiz's setting now, for a deleted quiz the one at the start of the attempt), not a
   * second copy of it. A result that may not show the key gives NO entry, so the caller cannot even tell there was a
   * texture question. Only ever the caller's results (the query carries `principal.sub`); at most REVEALED_PICKS_LIMIT
   * picks (more is a programming error: throws). Nothing of the key is returned: where the question was, not where the
   * answer was.
   */
  abstract revealedTextureQuestions(
    principal: Principal,
    picks: readonly { readonly quizId: string; readonly attempt: number }[],
  ): Promise<ReadonlyMap<string, readonly TextureQuestionRef[]>>;

  /**
   * AN-031, ASM-075: whether the caller's OWN results of the given attempts passed, each by the limit its attempt
   * started with, and that limit, keyed by quiz. An attempt without a result gives no entry. At most REVEALED_PICKS_LIMIT picks.
   */
  abstract passedResults(
    principal: Principal,
    picks: readonly { readonly quizId: string; readonly attempt: number }[],
  ): Promise<ReadonlyMap<string, ResultVerdict>>;
}

export interface ResultVerdict {
  readonly passed: boolean;
  readonly passPercent: number;
}

/** A texture question of a result: where in which model the student was asked to find an area (no colour, no name). */
export interface TextureQuestionRef {
  readonly questionId: string;
  readonly modelId: string;
  readonly textureId: string;
}

/** The most results `revealedTextureQuestions` reads at once (the analytics summary asks for at most 20 weak spots). */
export const REVEALED_PICKS_LIMIT = 50;

@Injectable()
export class AssessmentPublicApiImpl extends AssessmentPublicApi {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(ASSESSMENT_CLOCK) private readonly clock: Clock,
    private readonly results: ResultsService,
  ) {
    super();
  }

  erase(): Promise<void> {
    return Promise.reject(new Error('assessment.erase is not implemented before #110 (M4)'));
  }

  async runningAttemptModelVersion(
    sub: string,
    quizId: string,
    modelId: string,
    textureId: string,
  ): Promise<number | null> {
    // acceptsWrites as a query: deadline + tolerance ≥ now, so an expired attempt the close job has not reached yet
    // does not count. Served by the partial index attempts_running { userId, quizId } (state in-progress); the
    // snapshot is small (one quiz), so the matching question is picked here.
    const lastWrite = new Date(this.clock().getTime() - TOLERANCE_MS);
    // $eq pins each client-supplied id to a plain value match (the ingest schema already allows strings only).
    const shows = { 'model.modelId': { $eq: modelId }, 'model.textures.textureId': { $eq: textureId } };
    const attempt = await this.mongo
      .db()
      .collection<AttemptDocument>(ATTEMPTS_COLLECTION)
      .findOne(
        {
          userId: sub,
          quizId: { $eq: quizId },
          state: 'in-progress',
          $or: [{ deadline: null }, { deadline: { $gte: lastWrite } }],
          'snapshot.questions': { $elemMatch: shows },
        },
        { projection: { _id: 0, 'snapshot.questions.type': 1, 'snapshot.questions.model': 1 } },
      );
    const question = attempt?.snapshot.questions.find(
      (q) =>
        q.type === 'TEXTURE_CLICK' &&
        q.model.modelId === modelId &&
        q.model.textures.some((t) => t.textureId === textureId),
    );
    return question?.type === 'TEXTURE_CLICK' ? question.model.version : null;
  }

  async quizOwnership(quizId: string): Promise<{ readonly ownerId: string | null } | null> {
    if (!(await this.results.quizKnown(quizId))) return null;
    return { ownerId: await this.results.ownerOf(quizId) };
  }

  /** The caller's own results of the picked attempts; never anyone else's (`userId` is the principal's). */
  private async ownResults(
    principal: Principal,
    picks: readonly { readonly quizId: string; readonly attempt: number }[],
  ): Promise<ResultDocument[]> {
    if (picks.length === 0) return [];
    if (picks.length > REVEALED_PICKS_LIMIT)
      throw new Error(`a read of own results takes at most ${REVEALED_PICKS_LIMIT} picks`);
    return this.mongo
      .db()
      .collection<ResultDocument>(RESULTS_COLLECTION)
      .find({
        userId: principal.sub,
        $or: picks.map((p) => ({ quizId: { $eq: p.quizId }, attemptNumber: { $eq: p.attempt } })),
      })
      .toArray();
  }

  async passedResults(
    principal: Principal,
    picks: readonly { readonly quizId: string; readonly attempt: number }[],
  ): Promise<ReadonlyMap<string, ResultVerdict>> {
    const docs = await this.ownResults(principal, picks);
    return new Map(
      docs.map((d) => [d.quizId, { passed: isPassed(d, d.passPercent), passPercent: passPercentOf(d.passPercent) }]),
    );
  }

  async revealedTextureQuestions(
    principal: Principal,
    picks: readonly { readonly quizId: string; readonly attempt: number }[],
  ): Promise<ReadonlyMap<string, readonly TextureQuestionRef[]>> {
    const revealed = new Map<string, readonly TextureQuestionRef[]>();
    for (const doc of await this.ownResults(principal, picks)) {
      if (!this.results.reveals(principal, await this.results.factsOf(doc, principal, true))) continue;
      const questions = doc.items.flatMap((item) =>
        item.question.type === 'TEXTURE_CLICK'
          ? [
              {
                questionId: item.questionId,
                modelId: item.question.model.modelId,
                textureId: item.question.model.textureId,
              },
            ]
          : [],
      );
      if (questions.length > 0) revealed.set(doc.quizId, questions);
    }
    return revealed;
  }
}
