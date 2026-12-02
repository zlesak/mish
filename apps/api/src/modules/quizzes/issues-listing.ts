import { Inject, Injectable } from '@nestjs/common';
import type { Filter } from 'mongodb';
import { checkQuizRefs, MAX_FINDINGS } from '@mish/quiz-core';
import { KIT_MATRIX, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { actionFilter, readFilter } from './access';
import { listConditions, listSort } from './list-query';
import { toCoreQuiz, toQuickView, type ListQuery, type QuickQuizView, type QuizDocument } from './quiz';
import { QuizzesService } from './quizzes.service';

/** What `hasIssues=true` pages through at most (QZ-047): the page size and the number of quizzes it checks. */
export const ISSUES_PAGE_MAX = 20;
export const ISSUES_SCAN_LIMIT = 200;

/** The permission action behind the filter (docs/security/permissions.yaml). */
export const LIST_ISSUES_ACTION = 'quiz.list-issues';

/**
 * listQuizzes?hasIssues=true (QZ-047, R55, #63 "Vyžaduje pozornost"). `issues` are computed, not stored (R43): only a
 * quiz that references models can have any, so those quizzes of the caller (everybody's for the admin) are read with
 * their questions, newest first in the requested sort, at most ISSUES_SCAN_LIMIT of them, and checked against the
 * models read ONCE for all of them (the same `checkQuizRefs` as the detail, QZ-043). Pages and `total` count the quizzes
 * found with a finding among those scanned. Who may use it is the cell of `quiz.list-issues` alone: a student has none
 * (an empty page, not 403), a teacher "owner", the admin everything.
 */
@Injectable()
export class IssuesListing {
  constructor(
    private readonly quizzes: QuizzesService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  async list(
    query: ListQuery,
    principal: Principal,
  ): Promise<{ total: number; page: number; elements: QuickQuizView[] }> {
    const empty = { total: 0, page: query.page, elements: [] };
    const access = await readFilter(actionFilter(this.matrix, LIST_ISSUES_ACTION, principal), principal, () => {
      throw new Error('quiz.list-issues has no chapter-access condition');
    });
    if (access === null) return empty;
    const where: Filter<QuizDocument> = {
      $and: [access, { 'modelIds.0': { $exists: true } }, ...listConditions(query)],
    };
    const docs = await this.quizzes.collection.find(where).sort(listSort(query)).limit(ISSUES_SCAN_LIMIT).toArray();
    if (docs.length === 0) return empty;
    const models = await this.quizzes.modelRefs(docs.flatMap((d) => d.modelIds));
    const broken: { doc: QuizDocument; count: number }[] = [];
    for (const doc of docs) {
      const count = checkQuizRefs(toCoreQuiz(doc), { models }, 'publish').slice(0, MAX_FINDINGS).length;
      if (count > 0) broken.push({ doc, count });
    }
    const size = Math.min(query.size, ISSUES_PAGE_MAX);
    const page = broken.slice(query.page * size, query.page * size + size);
    return {
      total: broken.length,
      page: query.page,
      elements: page.map(({ doc, count }) => {
        const { questions: _questions, ...rest } = doc;
        return { ...toQuickView(rest), issueCount: count };
      }),
    };
  }
}
