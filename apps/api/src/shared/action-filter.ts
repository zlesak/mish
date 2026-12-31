import { pendingFilter, type PendingFilter, type PermissionMatrix, type Principal } from '@mish/service-kit';

/**
 * The pending conditions of ONE action as a list filter (what the guard computes for a whole operation): the cells of
 * the caller's roles in `action`, nothing of the operation's other actions. The `hasIssues=true` lists (QZ-047, CH-039)
 * list by `quiz.list-issues` / `chapter.list-issues` alone, so what a teacher may read through `*.read-others` (Q10 A)
 * never widens them.
 */
export function actionFilter(matrix: PermissionMatrix, actionId: string, principal: Principal): PendingFilter {
  if (!matrix.actions.has(actionId)) throw new Error(`action ${actionId} is not in the permission matrix`);
  return pendingFilter(matrix, [actionId], principal);
}
