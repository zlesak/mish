import type { Filter } from 'mongodb';
import {
  ROLES,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import type { ChaptersPublicApi } from '../chapters';
import type { QuizDocument } from './quiz';

/**
 * Read access to quizzes (ADR 0006 R49, permissions.yaml `quiz.*`). One definition of the matrix condition
 * `chapter-access` in two forms that must agree: `hasChapterAccess` for one loaded quiz (detail, summary, the port)
 * and `readFilter` as a query for lists (README "výpisy nevracejí 403"). Both ask `chapters` which chapters the caller
 * may read (`ChaptersPublicApi.filterReadable`, the same filter as listChapters), so a student never sees a quiz of a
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

/**
 * Turns the guard's pending conditions of a list into a query (fail closed: an unknown condition throws). `null` = the
 * caller may see nothing. `readableChapterIds` is asked at most once, and only when a clause needs chapter-access.
 */
export async function readFilter(
  filter: PendingFilter,
  principal: Principal,
  readableChapterIds: () => Promise<readonly string[]>,
): Promise<Filter<QuizDocument> | null> {
  if (filter.unrestricted) return {};
  let readable: readonly string[] | undefined;
  const alternatives: Filter<QuizDocument>[] = [];
  for (const { when } of filter.anyOf) {
    const clauses: Filter<QuizDocument>[] = [];
    for (const condition of when) {
      switch (condition) {
        case 'published':
          clauses.push({ state: 'published' });
          break;
        case 'draft':
          clauses.push({ state: 'draft' });
          break;
        case 'owner':
          clauses.push({ ownerId: principal.sub });
          break;
        case 'not-owner':
          // D6/AUTH-009: content without an owner counts as foreign.
          clauses.push({ ownerId: { $ne: principal.sub } });
          break;
        case 'chapter-access':
          readable ??= await readableChapterIds();
          clauses.push({ $or: [{ chapterId: null }, { chapterId: { $in: [...readable] } }] });
          break;
        default:
          throw new Error(`quiz lists cannot filter by condition ${condition}`);
      }
    }
    alternatives.push(clauses.length === 1 ? clauses[0]! : { $and: clauses });
  }
  if (alternatives.length === 0) return null;
  return alternatives.length === 1 ? alternatives[0]! : { $or: alternatives };
}

/**
 * The pending conditions of ONE action as a list filter (what the guard computes for a whole operation): the cells of
 * the caller's roles in `action`, nothing of the operation's other actions. `hasIssues=true` (QZ-047) lists by
 * `quiz.list-issues` alone, so what a teacher may read through `quiz.read-others` (Q10 A) never widens it.
 */
export function actionFilter(matrix: PermissionMatrix, actionId: string, principal: Principal): PendingFilter {
  const action = matrix.actions.get(actionId);
  if (action === undefined) throw new Error(`action ${actionId} is not in the permission matrix`);
  const anyOf: { action: string; role: (typeof ROLES)[number]; when: readonly string[] }[] = [];
  for (const role of ROLES) {
    const cell = action.cells[role];
    if (!principal.roles.has(role) || cell?.effect !== 'allow') continue;
    if (cell.when.length === 0) return { unrestricted: true, anyOf: [] };
    anyOf.push({ action: actionId, role, when: cell.when });
  }
  return { unrestricted: false, anyOf };
}
