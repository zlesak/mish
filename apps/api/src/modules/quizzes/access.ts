import type { Filter } from 'mongodb';
import {
  pendingFilterFor,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { compileFilter, filterUses } from '../../shared/compile-filter';
import type { ChaptersPublicApi } from '../chapters';
import type { QuizDocument } from './quiz';

/**
 * Read access to quizzes (ADR 0006 R49, permissions.yaml `quiz.*`). One definition of the matrix condition
 * `chapter-access` in two forms that must agree: `hasChapterAccess` for one loaded quiz (detail, summary, the port)
 * and `readFilter` as a query for lists (README "výpisy nevracejí 403"). Both ask `chapters` which chapters the caller
 * may read (`ChaptersPublicApi.filterReadable`, as getChapter: `readableChapterFilter`), so a student never sees a quiz of a
 * draft or ungranted chapter (#58, #119). Q11 A: a quiz without a chapter satisfies the condition.
 */
export async function hasChapterAccess(
  doc: Pick<QuizDocument, 'chapterId'>,
  principal: Principal,
  chapters: ChaptersPublicApi,
): Promise<boolean> {
  if (doc.chapterId === null) return true;
  return (await chapters.filterReadable(principal, [doc.chapterId])).length === 1;
}

/** The matrix facts of a loaded quiz (checkOrder step "load"). The entity is handed to the handler, never serialized. */
export function quizFacts(doc: QuizDocument, chapterAccess: boolean): ResourceFacts {
  return {
    entity: doc,
    ownerId: doc.ownerId,
    conditions: {
      published: doc.state === 'published',
      draft: doc.state === 'draft',
      'chapter-access': chapterAccess,
    },
    audit: { type: 'quiz', id: doc._id, name: doc.name },
  };
}

type QuizListCondition = 'published' | 'draft' | 'owner' | 'not-owner' | 'chapter-access';

/**
 * The guard's pending conditions of a quiz list as a query (compileFilter). `null` = the caller may see nothing.
 * `readableChapterIds` is asked at most once, and only when the filter uses chapter-access.
 */
export async function readFilter(
  filter: PendingFilter,
  principal: Principal,
  readableChapterIds: () => Promise<readonly string[]>,
): Promise<Filter<QuizDocument> | null> {
  const readable = filterUses(filter, 'chapter-access') ? await readableChapterIds() : [];
  return compileFilter<QuizDocument, QuizListCondition>(filter, {
    published: () => ({ state: 'published' }),
    draft: () => ({ state: 'draft' }),
    owner: () => ({ ownerId: principal.sub }),
    // D6/AUTH-009: content without an owner counts as foreign.
    'not-owner': () => ({ ownerId: { $ne: principal.sub } }),
    'chapter-access': () => ({ $or: [{ chapterId: null }, { chapterId: { $in: [...readable] } }] }),
  });
}

/**
 * Which quizzes the plain list carries: the actions of `getQuizSummary` (quiz.read-granted, read-own, read-others) and
 * nothing else, so every row can be opened. The operation `listQuizzes` also carries quiz.list-issues; that action
 * decides the `hasIssues=true` list alone (QZ-047).
 */
export function readableQuizFilter(matrix: PermissionMatrix, principal: Principal): PendingFilter {
  return pendingFilterFor(matrix, 'getQuizSummary', principal);
}
