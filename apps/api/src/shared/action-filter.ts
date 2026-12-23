import { ROLES, type PendingFilter, type PermissionMatrix, type Principal } from '@mish/service-kit';

/**
 * The pending conditions of ONE action as a list filter (what the guard computes for a whole operation): the cells of
 * the caller's roles in `action`, nothing of the operation's other actions. The `hasIssues=true` lists (QZ-047, CH-039)
 * list by `quiz.list-issues` / `chapter.list-issues` alone, so what a teacher may read through `*.read-others` (Q10 A)
 * never widens them.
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

/**
 * The same for the actions of an operation, evaluated for a list that answers as that operation does: the plain list of
 * quizzes is what getQuizSummary would answer, without the other actions of listQuizzes (#374).
 */
export function operationFilter(matrix: PermissionMatrix, operationId: string, principal: Principal): PendingFilter {
  const actions = matrix.operations.get(operationId);
  if (actions === undefined) throw new Error(`operation ${operationId} is not in the permission matrix`);
  const filters = actions.map((id) => actionFilter(matrix, id, principal));
  if (filters.some((f) => f.unrestricted)) return { unrestricted: true, anyOf: [] };
  return { unrestricted: false, anyOf: filters.flatMap((f) => f.anyOf) };
}
