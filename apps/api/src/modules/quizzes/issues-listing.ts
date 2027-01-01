import { Inject, Injectable } from '@nestjs/common';
import type { Filter } from 'mongodb';
import { decide, KIT_MATRIX, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { actionFilter } from '../../shared/action-filter';
import { readFilter } from './access';
import { listConditions } from './list-query';
import { listSort } from '../../shared/list-query';
import { LIST_PROJECTION, toQuickView, type ListQuery, type QuickQuizView, type QuizDocument } from './quiz';
import { QuizzesService } from './quizzes.service';

/** The permission action behind the filter (docs/security/permissions.yaml). */
export const LIST_ISSUES_ACTION = 'quiz.list-issues';

/**
 * listQuizzes?hasIssues=true (QZ-047, QZ-049, R55, #63 and #233 "Vyžaduje pozornost"): a query over the stored
 * projection `issueCount > 0` (written by the quiz's own writes and by the model-event consumer, issue-projection.ts)
 * with the plain list's other filters, sort and paging, and a real `total` – no scan limit, no call to `models`. Who
 * may use it is the cell of `quiz.list-issues` alone: a student has none (an empty page, not 403), a teacher "owner",
 * the admin everything.
 */
@Injectable()
export class IssuesListing {
  constructor(
    private readonly quizzes: QuizzesService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  /**
   * What a row of the plain list says about findings (QZ-047): the stored count, only when there is one and only to
   * those `quiz.list-issues` allows for that quiz. Everybody else gets no field, so nothing is told by it. No query of
   * its own: the list already reads the documents.
   */
  countFor(principal: Principal): (doc: Pick<QuizDocument, 'ownerId' | 'issueCount'>) => { issueCount?: number } {
    return (doc) => {
      const count = doc.issueCount ?? 0;
      if (count === 0) return {};
      return decide(this.matrix, [LIST_ISSUES_ACTION], principal, { ownerId: doc.ownerId }).ok
        ? { issueCount: count }
        : {};
    };
  }

  async list(
    query: ListQuery,
    principal: Principal,
  ): Promise<{ total: number; page: number; elements: QuickQuizView[] }> {
    const access = await readFilter(actionFilter(this.matrix, LIST_ISSUES_ACTION, principal), principal, () => {
      throw new Error('quiz.list-issues has no chapter-access condition');
    });
    if (access === null) return { total: 0, page: query.page, elements: [] };
    const where: Filter<QuizDocument> = { $and: [access, { issueCount: { $gt: 0 } }, ...listConditions(query)] };
    const [docs, total] = await Promise.all([
      this.quizzes.collection
        .find(where, { projection: LIST_PROJECTION })
        .sort(listSort(query))
        .skip(query.page * query.size)
        .limit(query.size)
        .toArray(),
      this.quizzes.collection.countDocuments(where),
    ]);
    return {
      total,
      page: query.page,
      elements: docs.map((doc) => ({ ...toQuickView(doc), issueCount: doc.issueCount ?? 0 })),
    };
  }
}
