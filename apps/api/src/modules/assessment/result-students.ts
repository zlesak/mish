// listQuizResultStudents (zlesak/mish#1000): the results of one quiz by student, one row each. A grouping of the same
// attempts listQuizResults shows the caller: the same pending filter (`self`, `quiz-owner`), the same names, the same
// audit of the admin's reads. Students' attempts only, as in the quiz overview (ASM-060, AN-012).
import { Inject, Injectable } from '@nestjs/common';
import type { Filter, MongoClient } from 'mongodb';
import { z } from 'zod';
import { KIT_AUDIT, KIT_MONGO, type AuditLog, type PendingFilter, type Principal } from '@mish/service-kit';
import { normalizeSearchText } from '@mish/content';
import { PASS_PERCENT_DEFAULT, passPercentOf } from '@mish/quiz-core';
import { literalRegex, queryText } from '../../shared/query-text';
import { UsersPublicApi } from '../users';
import { resultReadFilter } from './access';
import {
  idSchema,
  QUIZ_OWNERS_COLLECTION,
  RESULTS_COLLECTION,
  type Completion,
  type QuizOwnerDocument,
  type ResultDocument,
} from './attempt';

export const resultStudentsQuerySchema = z.object({
  quizId: idSchema,
  page: z.coerce.number().int().min(0).max(1_000_000).default(0),
  size: z.coerce.number().int().min(1).max(100).default(20),
  sortBy: z.enum(['userName', 'lastSubmitted', 'lastPercentage', 'bestPercentage']).default('userName'),
  sortDir: z.enum(['asc', 'desc']).default('asc'),
  studentName: queryText(200).optional(),
  groupId: idSchema.optional(),
  courseId: idSchema.optional(),
});
export type ResultStudentsQuery = z.infer<typeof resultStudentsQuerySchema>;

const SORT_FIELDS = {
  userName: ['last.userNameKey'],
  lastSubmitted: ['last.created'],
  lastPercentage: ['last.percentage'],
  // The order of "best" itself: a passed one before one that failed, then the percentage.
  bestPercentage: ['best.passed', 'best.percentage'],
} as const;

const rowSort = ({ sortBy, sortDir }: Pick<ResultStudentsQuery, 'sortBy' | 'sortDir'>) => {
  const dir = sortDir === 'asc' ? 1 : -1;
  return Object.fromEntries([...SORT_FIELDS[sortBy], '_id'].map((field) => [field, dir] as const));
};

/** isPassed of quiz-core in the pipeline: on points, by the limit of the attempt itself (ASM-075). */
const PASSED = {
  $and: [
    { $gt: ['$maxScore', 0] },
    {
      $gte: [
        { $multiply: ['$totalScore', 100] },
        { $multiply: [{ $ifNull: ['$passPercent', PASS_PERCENT_DEFAULT] }, '$maxScore'] },
      ],
    },
  ],
};

interface Attempt {
  _id: string;
  attemptNumber: number;
  completion: Completion;
  totalScore: number;
  maxScore: number;
  percentage: number;
  passPercent?: number;
  created: Date;
  missedDueAt?: Date | null;
}

interface Row {
  _id: string;
  attemptCount: number;
  last: Attempt & { userName: string | null };
  /** A passed one, then the highest percentage, then the latest (the fields are compared in this order). */
  best: Omit<Attempt, '_id'> & { id: string };
}

const attemptOf = (id: string, a: Omit<Attempt, '_id'>) => ({
  id,
  attemptNumber: a.attemptNumber,
  completion: a.completion,
  totalScore: a.totalScore,
  maxScore: a.maxScore,
  percentage: a.percentage,
  created: a.created.toISOString(),
  passPercent: passPercentOf(a.passPercent),
  missedDueAt: a.missedDueAt?.toISOString() ?? null,
});

@Injectable()
export class ResultStudentsService {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    private readonly users: UsersPublicApi,
  ) {}

  /** `students` = the group / course filter already decided by ResultScope; it only narrows `access`. */
  async list(
    query: ResultStudentsQuery,
    filter: PendingFilter,
    principal: Principal,
    students: readonly string[] | undefined,
  ) {
    const db = this.mongo.db();
    const owned = principal.roles.has('teacher')
      ? (
          await db
            .collection<QuizOwnerDocument>(QUIZ_OWNERS_COLLECTION)
            .find({ ownerId: principal.sub }, { projection: { _id: 1 } })
            .toArray()
        ).map((o) => o._id)
      : [];
    const access = resultReadFilter(filter, principal, owned);
    if (access === null) return { total: 0, page: query.page, elements: [] };
    const and: Filter<ResultDocument>[] = [access, { quizId: { $eq: query.quizId } }, { learner: true }];
    if (students !== undefined) and.push({ userId: { $in: [...students] } });
    // The name is searched after the grouping: a renamed student keeps all attempts in the count.
    const name = normalizeSearchText(query.studentName ?? '');
    const [out] = await db
      .collection<ResultDocument>(RESULTS_COLLECTION)
      .aggregate<{ page: Row[]; total: { n: number }[] }>([
        { $match: { $and: and } },
        { $project: { items: 0 } },
        { $sort: { created: -1, _id: -1 } },
        {
          $group: {
            _id: '$userId',
            attemptCount: { $sum: 1 },
            last: { $first: '$$ROOT' },
            best: {
              $max: {
                passed: PASSED,
                percentage: '$percentage',
                created: '$created',
                id: '$_id',
                attemptNumber: '$attemptNumber',
                completion: '$completion',
                totalScore: '$totalScore',
                maxScore: '$maxScore',
                passPercent: '$passPercent',
                missedDueAt: '$missedDueAt',
              },
            },
          },
        },
        ...(name ? [{ $match: { 'last.userNameKey': { $regex: literalRegex(name) } } }] : []),
        {
          $facet: {
            page: [{ $sort: rowSort(query) }, { $skip: query.page * query.size }, { $limit: query.size }],
            total: [{ $count: 'n' }],
          },
        },
      ])
      .toArray();
    const rows = out?.page ?? [];
    const foreign = rows.filter((r) => r._id !== principal.sub);
    const ownsQuiz = owned.includes(query.quizId);
    // Q4 (R49), as in listQuizResults: the admin's read of other people's results is audited, without content.
    if (principal.roles.has('admin') && foreign.length > 0 && !(principal.roles.has('teacher') && ownsQuiz)) {
      this.audit.record({
        action: 'result.read-others',
        outcome: 'success',
        entity: { type: 'result-list', id: query.quizId },
        permissions: ['result.read-others'],
      });
    }
    const names =
      foreign.length === 0 ? new Map<string, string>() : await this.users.displayNames(foreign.map((r) => r._id));
    return {
      total: out?.total[0]?.n ?? 0,
      page: query.page,
      elements: rows.map((r) => ({
        userId: r._id,
        ...(r._id === principal.sub ? {} : { userName: names.get(r._id) ?? r.last.userName ?? null }),
        attemptCount: r.attemptCount,
        last: attemptOf(r.last._id, r.last),
        best: attemptOf(r.best.id, r.best),
      })),
    };
  }
}
