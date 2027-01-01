import { Inject, Injectable } from '@nestjs/common';
import type { Collection, Document, Filter, MongoClient, Sort } from 'mongodb';
import { z } from 'zod';
import {
  decide,
  KIT_AUDIT,
  KIT_MATRIX,
  KIT_MONGO,
  type AuditLog,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
  subjectSchema,
} from '@mish/service-kit';
import { normalizeSearchText } from '@mish/content';
import { UsersPublicApi } from '../users';
import { literalRegex, queryText } from '../../shared/query-text';
import { resultFacts, resultReadFilter } from './access';
import {
  idSchema,
  QUIZ_OWNERS_COLLECTION,
  RESULTS_COLLECTION,
  toQuickResult,
  toResult,
  type QuizOwnerDocument,
  type ResultDocument,
} from './attempt';
import { analyseQuestions, FirstAttemptCollector, type AnalysisInput } from './item-analysis';
import { OverviewAccumulator, withAnalysis, type OverviewInput } from './overview';
import { QuizzesForAssessment } from './ports';
import { queryValues } from '../../shared/query-values';

const dateTime = z.iso.datetime({ offset: true });

export const resultListQuerySchema = z.object({
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(10),
  sortBy: z.enum(['created', 'name', 'percentage', 'totalScore', 'userName']).default('created'),
  sortDir: z.enum(['asc', 'desc']).default('desc'),
  name: queryText(200).optional(),
  createdFrom: dateTime.optional(),
  createdTo: dateTime.optional(),
  // SRC-021: each one value or several (repeated parameter), an OR within the filter.
  quizId: queryValues(idSchema),
  chapterId: queryValues(idSchema),
  userId: queryValues(subjectSchema),
  // PV-5 (R87, ASM-067): resolved by ResultScope before the query; only narrows what `access` already allows.
  groupId: idSchema.optional(),
  courseId: idSchema.optional(),
  latestPerQuiz: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  // #395 (ASM-060, AN-012): only students' attempts, the overview's rule; ANDed with `access`, so it only narrows.
  learnersOnly: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
});
export type ResultListQuery = z.infer<typeof resultListQuerySchema>;

/** List rows never carry items: the projection keeps the key (and answers) out of list reads altogether (AUTH-015). */
const LIST_PROJECTION = { items: 0 } as const;

/**
 * Results (ADR 0006 R45–R47, R49): lists as filters, the detail with the key only when the matrix allows it (R47),
 * the per-quiz overview, and the admin's audited reads (Q4). Who owns a quiz comes from this module's own projection
 * (QuizOwnersConsumer), never from `quizzes` (T-B3-02), so results of a deleted quiz stay with its last owner.
 */
@Injectable()
export class ResultsService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly users: UsersPublicApi,
    private readonly quizzes: QuizzesForAssessment,
  ) {}

  private get results(): Collection<ResultDocument> {
    return this.mongo.db().collection<ResultDocument>(RESULTS_COLLECTION);
  }

  private get owners(): Collection<QuizOwnerDocument> {
    return this.mongo.db().collection<QuizOwnerDocument>(QUIZ_OWNERS_COLLECTION);
  }

  async get(id: string): Promise<ResultDocument | null> {
    return this.results.findOne({ _id: id });
  }

  async ownerOf(quizId: string): Promise<string | null> {
    return (await this.owners.findOne({ _id: { $eq: quizId } }))?.ownerId ?? null;
  }

  async quizKnown(quizId: string): Promise<boolean> {
    return (
      (await this.owners.countDocuments({ _id: { $eq: quizId } }, { limit: 1 })) > 0 ||
      (await this.results.countDocuments({ quizId: { $eq: quizId } }, { limit: 1 })) > 0
    );
  }

  /** R47 "at display time": the quiz's setting now; for a deleted quiz the attempt's snapshot. */
  async showsCorrectAnswers(doc: ResultDocument): Promise<boolean> {
    return (await this.quizzes.showCorrectAnswers(doc.quizId)) ?? doc.showCorrectAnswers;
  }

  /** The facts of a result for the guard and for the reveal decision. */
  async factsOf(doc: ResultDocument, principal: Principal, withReveal: boolean): Promise<ResourceFacts> {
    const owner = await this.ownerOf(doc.quizId);
    return resultFacts(doc, principal, owner, withReveal ? await this.showsCorrectAnswers(doc) : false);
  }

  /** R47 / ASM-053: correctAnswer only where result.read-correct-answers allows (self + setting, quiz owner, admin). */
  reveals(principal: Principal, facts: ResourceFacts): boolean {
    return decide(this.matrix, ['result.read-correct-answers'], principal, facts).ok;
  }

  /**
   * Q4 (R49, main 30. 11.): the admin's read of a result that is neither theirs nor of a quiz they own as a teacher is
   * audited `result.read-others`, without content (AUD-003).
   */
  private readsAsAdmin(principal: Principal, userId: string, quizOwned: boolean): boolean {
    if (!principal.roles.has('admin') || userId === principal.sub) return false;
    return !(principal.roles.has('teacher') && quizOwned);
  }

  /** getQuizResult / getQuizResultSummary after the guard. */
  async detail(doc: ResultDocument, facts: ResourceFacts, principal: Principal, withItems: boolean) {
    const owned = facts.conditions?.['quiz-owner'] === true;
    if (this.readsAsAdmin(principal, doc.userId, owned)) {
      this.audit.record({
        action: 'result.read-others',
        outcome: 'success',
        entity: { type: 'result', id: doc._id },
        permissions: ['result.read-others'],
      });
    }
    const userName = await this.userNameFor(doc, principal);
    return withItems ? toResult(doc, userName, this.reveals(principal, facts)) : toQuickResult(doc, userName);
  }

  /** The student's name only on someone else's result (teacher, admin; R32), the current one preferred. */
  private async userNameFor(doc: ResultDocument, principal: Principal): Promise<string | null | undefined> {
    if (doc.userId === principal.sub) return undefined;
    return (await this.users.displayNames([doc.userId])).get(doc.userId) ?? doc.userName ?? null;
  }

  /** The submission's response: a fresh resultView every time, so a replay follows R47 at display time too. */
  async submitted(doc: ResultDocument, principal: Principal) {
    const facts = await this.factsOf(doc, principal, true);
    return toResult(doc, undefined, this.reveals(principal, facts));
  }

  // ------------------------------------------------------------------------------------------------------------ list

  /**
   * listQuizResults (AUTH-015, ASM-055, ASM-059, R46): a filter, never 403 for what the caller may read. `students` =
   * the group / course filter already decided by ResultScope (PV-5, ASM-067): it is ANDed with `access`, never in place
   * of it, so it only narrows. `learnersOnly` (#395) is ANDed the same way.
   */
  async list(
    query: ResultListQuery,
    filter: PendingFilter,
    principal: Principal,
    students: readonly string[] | undefined = undefined,
  ) {
    const empty = { total: 0, page: query.page, elements: [] };
    // Quizzes the caller owns as a teacher: the `quiz-owner` filter, and the audit exception of an admin who is also
    // that quiz's teacher-owner (an admin's filter is unrestricted, so it must not decide whether to look them up).
    const owned = principal.roles.has('teacher')
      ? (await this.owners.find({ ownerId: principal.sub }, { projection: { _id: 1 } }).toArray()).map((o) => o._id)
      : [];
    // R46: latestPerQuiz is always the caller's own results, whatever else the caller may see.
    const access: Filter<ResultDocument> | null = query.latestPerQuiz
      ? { userId: principal.sub }
      : resultReadFilter(filter, principal, owned);
    if (access === null) return empty;
    const and: Filter<ResultDocument>[] = [access];
    if (query.quizId !== undefined) and.push({ quizId: { $in: query.quizId } });
    if (query.chapterId !== undefined) and.push({ chapterId: { $in: query.chapterId } });
    if (query.userId !== undefined) and.push({ userId: { $in: query.userId } });
    if (students !== undefined) and.push({ userId: { $in: [...students] } });
    // #395: the stored mark of the attempt (`learner`, #383), the same as overview(); it never leaves the server. No
    // index of its own: it rides on the access / quiz / user index scans, and staff trials are the rare case.
    if (query.learnersOnly) and.push({ learner: true });
    const name = normalizeSearchText(query.name ?? '');
    if (name) and.push({ nameKey: { $regex: literalRegex(name) } });
    if (query.createdFrom !== undefined || query.createdTo !== undefined) {
      and.push({
        created: {
          ...(query.createdFrom === undefined ? {} : { $gte: new Date(query.createdFrom) }),
          ...(query.createdTo === undefined ? {} : { $lte: new Date(query.createdTo) }),
        },
      });
    }
    const where: Filter<ResultDocument> = and.length === 1 ? and[0]! : { $and: and };
    const dir = query.sortDir === 'asc' ? 1 : -1;
    // SRC-008: the two names are ordered by their folded keys.
    const field = query.sortBy === 'name' ? 'nameKey' : query.sortBy === 'userName' ? 'userNameKey' : query.sortBy;
    const sort: Sort & Record<string, 1 | -1> = { [field]: dir, _id: dir };

    let docs: ResultDocument[];
    let total: number;
    if (query.latestPerQuiz) {
      const pipeline: Document[] = [
        { $match: where },
        { $project: LIST_PROJECTION },
        { $sort: { created: -1, _id: -1 } },
        { $group: { _id: '$quizId', doc: { $first: '$$ROOT' } } },
        { $replaceRoot: { newRoot: '$doc' } },
        {
          $facet: {
            page: [{ $sort: sort }, { $skip: query.page * query.size }, { $limit: query.size }],
            total: [{ $count: 'n' }],
          },
        },
      ];
      const [out] = await this.results
        .aggregate<{ page: ResultDocument[]; total: { n: number }[] }>(pipeline)
        .toArray();
      docs = out?.page ?? [];
      total = out?.total[0]?.n ?? 0;
    } else {
      [docs, total] = await Promise.all([
        this.results
          .find(where, { projection: LIST_PROJECTION })
          .sort(sort)
          .skip(query.page * query.size)
          .limit(query.size)
          .toArray(),
        this.results.countDocuments(where),
      ]);
    }

    const ownedSet = new Set(owned);
    const foreign = docs.filter((d) => d.userId !== principal.sub);
    if (foreign.some((d) => this.readsAsAdmin(principal, d.userId, ownedSet.has(d.quizId)))) {
      this.audit.record({
        action: 'result.read-others',
        outcome: 'success',
        entity: { type: 'result-list', ...(query.quizId?.length === 1 ? { id: query.quizId[0] } : {}) },
        permissions: ['result.read-others'],
      });
    }
    const names =
      foreign.length === 0 ? new Map<string, string>() : await this.users.displayNames(foreign.map((d) => d.userId));
    return {
      total,
      page: query.page,
      elements: docs.map((d) =>
        toQuickResult(d, d.userId === principal.sub ? undefined : (names.get(d.userId) ?? d.userName ?? null)),
      ),
    };
  }

  // -------------------------------------------------------------------------------------------------------- overview

  /**
   * getQuizResultsOverview (#56, ASM-060, AN-020…AN-025): streamed over the quiz's results, one pass for the overview and
   * for the question analysis. The projection reads the key (`correctAnswer`) and the answers server side only to grade
   * "wrong"; item-analysis keeps compact, normalised records and nothing but aggregates leaves the method (R77, S7).
   * `students` (PV-5): the group / course filter; the query reads only their results, so every count and every
   * threshold of the analysis (≥ 5, ≥ 10, 2 for a text) is over the filtered set (AN-064).
   * #383: students' attempts only (`learner: true`, the AN-012 mark of the attempt): a trial of the owner or of any other
   * teacher or admin counts in neither the overview nor the analysis, with or without the filter. The result list, the
   * result itself and "Moje výsledky" still show them.
   */
  async overview(quizId: string, students: readonly string[] | undefined = undefined) {
    const acc = new OverviewAccumulator(quizId);
    const first = new FirstAttemptCollector();
    // $eq pins the client-supplied id to a plain value match (CodeQL js/sql-injection).
    const filter = {
      quizId: { $eq: quizId },
      learner: true,
      ...(students === undefined ? {} : { userId: { $in: [...students] } }),
    };
    const cursor = this.results.find(filter, {
      projection: {
        userId: 1,
        name: 1,
        percentage: 1,
        passPercent: 1,
        created: 1,
        attemptNumber: 1,
        completion: 1,
        'items.questionId': 1,
        'items.outcome': 1,
        'items.question.questionText': 1,
        'items.question.type': 1,
        'items.textureAreas.chosen': 1,
        'items.question.model.modelId': 1,
        'items.question.model.textureId': 1,
        'items.answer': 1,
        'items.correctAnswer.itemId': 1,
        'items.correctAnswer.itemIds': 1,
      },
    });
    for await (const r of cursor) {
      acc.add(r as unknown as OverviewInput);
      first.add(r as unknown as AnalysisInput);
    }
    // AN-065 / MOD-033: the matrix names areas from the results themselves (the chosen area of each attempt's own
    // model version), so no lookup in the current model.
    return withAnalysis(acc.result(), analyseQuestions(first));
  }
}
