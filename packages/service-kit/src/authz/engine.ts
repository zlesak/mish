import type { Principal, Role } from '../auth/principal';
import { ROLES } from '../auth/principal';
import type { AppError } from '../result/problem';
import { err, ok, type Result } from '../result/result';
import type { Cell, PermissionMatrix } from './matrix';

/**
 * What the module knows about the object (checkOrder step "load"). Ownership conditions are derived from ids, so a
 * module cannot get them subtly wrong; every other condition is a fact the module computes (published, access-grant…).
 * A condition nobody supplied is false: unknown means deny.
 */
export interface ResourceFacts {
  /** D6: permissions use ownerId (creatorId is history). null = content without an owner, treated as foreign (AUTH-009). */
  readonly ownerId?: string | null;
  /** Owner of a result (`self`). */
  readonly userId?: string;
  /** Who started an operation (`initiator`). */
  readonly initiatorId?: string;
  readonly conditions?: Readonly<Partial<Record<string, boolean>>>;
  /** The loaded object itself, handed to the route handler so it is not loaded twice. */
  readonly entity?: unknown;
  /** For the audit record: entity type, id and name (never user-written content, AUD-003). */
  readonly audit?: { readonly type: string; readonly id?: string; readonly name?: string };
}

export function conditionHolds(name: string, principal: Principal, resource: ResourceFacts): boolean {
  switch (name) {
    case 'owner':
      return resource.ownerId !== undefined && resource.ownerId !== null && resource.ownerId === principal.sub;
    case 'not-owner':
      return resource.ownerId === undefined || resource.ownerId === null || resource.ownerId !== principal.sub;
    case 'self':
      return resource.userId !== undefined && resource.userId === principal.sub;
    case 'initiator':
      return resource.initiatorId !== undefined && resource.initiatorId === principal.sub;
    default:
      return resource.conditions?.[name] === true;
  }
}

/**
 * checkOrder step "role": the coarse gate before anything is loaded. The roles with an allow or undecided cell in any
 * action of the operation; [] = any signed-in user (everyone has student). This is what x-mish-roles in the contract
 * must say, which scripts/security/check-matrix.sh verifies.
 */
export function requiredRoles(matrix: PermissionMatrix, operationId: string): readonly Role[] {
  const actions = matrix.operations.get(operationId);
  if (actions === undefined) throw new Error(`operation ${operationId} is not in the permission matrix`);
  const roles = new Set<Role>();
  for (const id of actions) {
    const action = matrix.actions.get(id);
    for (const role of ROLES) {
      const effect = action?.cells[role]?.effect;
      if (effect === 'allow' || effect === 'undecided') roles.add(role);
    }
  }
  return roles.size === ROLES.length ? [] : ROLES.filter((r) => roles.has(r));
}

/**
 * A denial. `reason` goes to the log and the audit record only: the response must not tell a student why a draft is
 * "not found" (D7), so it carries just the code (and params.roles for ROLE_REQUIRED, AUTH-022).
 */
export interface Denial extends AppError {
  readonly code: 'ROLE_REQUIRED' | 'NOT_PERMITTED' | 'NOT_FOUND';
  readonly reason: string;
}

export function checkRole(matrix: PermissionMatrix, operationId: string, principal: Principal): Result<void, Denial> {
  const roles = requiredRoles(matrix, operationId);
  if (roles.length === 0 || roles.some((r) => principal.roles.has(r))) return ok(undefined);
  return err({
    code: 'ROLE_REQUIRED',
    params: { roles: [...roles] },
    reason: `${operationId} needs one of ${roles.join(', ')}`,
  });
}

export interface Decision {
  readonly allowed: true;
  /**
   * Decided without the object (a route without a loader, e.g. a list): an allow cell with conditions let it through
   * and the module must apply those conditions as a query filter ("výpisy nevracejí 403", README).
   */
  readonly deferred: boolean;
  /** Actions whose cell allowed it. */
  readonly matched: readonly string[];
  /** Undecided cells that applied; they deny until decided (README), the question explains why. */
  readonly undecided: readonly string[];
}

const MISSING: Cell = { effect: 'deny', when: [] };

/**
 * What a filtered list must still apply after the guard (README "výpisy nevracejí 403"): `unrestricted` when an
 * unconditional allow cell of one of the caller's roles covers the list, otherwise the caller may see an object only if
 * it satisfies all conditions of at least one entry of `anyOf`.
 */
export interface PendingFilter {
  readonly unrestricted: boolean;
  readonly anyOf: readonly { readonly action: string; readonly role: Role; readonly when: readonly string[] }[];
}

export function pendingFilter(
  matrix: PermissionMatrix,
  actionIds: readonly string[],
  principal: Principal,
): PendingFilter {
  const anyOf: { action: string; role: Role; when: readonly string[] }[] = [];
  for (const id of actionIds) {
    const action = matrix.actions.get(id);
    for (const role of ROLES) {
      const cell = action?.cells[role];
      if (!principal.roles.has(role) || cell?.effect !== 'allow') continue;
      if (cell.when.length === 0) return { unrestricted: true, anyOf: [] };
      anyOf.push({ action: id, role, when: cell.when });
    }
  }
  return { unrestricted: false, anyOf };
}

/**
 * The pending filter of an operation for a caller computed from the matrix, as the guard does for a list route; for
 * reads without a route of their own (another module's list, a history).
 */
export function pendingFilterFor(matrix: PermissionMatrix, operationId: string, principal: Principal): PendingFilter {
  const actions = matrix.operations.get(operationId);
  if (actions === undefined) throw new Error(`operation ${operationId} is not in the permission matrix`);
  const anyOf: { action: string; role: (typeof ROLES)[number]; when: readonly string[] }[] = [];
  for (const id of actions) {
    const action = matrix.actions.get(id);
    for (const role of ROLES) {
      const cell = action?.cells[role];
      if (!principal.roles.has(role) || cell?.effect !== 'allow') continue;
      if (cell.when.length === 0) return { unrestricted: true, anyOf: [] };
      anyOf.push({ action: id, role, when: cell.when });
    }
  }
  return { unrestricted: false, anyOf };
}

/** Whether any cell of these actions has conditions, i.e. the decision needs the object (or a list filter). */
export function isConditional(matrix: PermissionMatrix, actionIds: readonly string[]): boolean {
  return actionIds.some((id) =>
    Object.values(matrix.actions.get(id)?.cells ?? {}).some((c) => (c?.when.length ?? 0) > 0),
  );
}

/**
 * checkOrder step "condition": allowed when, for one of the caller's roles (roles add up), some action has an allow
 * cell whose conditions all hold. Everything else denies: deny cells, undecided cells (until decided), missing roles.
 * A denial is 404 when an applicable cell says denyAs 404 (D7: do not reveal drafts and ungranted content), else 403.
 */
export function decide(
  matrix: PermissionMatrix,
  actionIds: readonly string[],
  principal: Principal,
  resource: ResourceFacts | undefined,
): Result<Decision, Denial> {
  const matched: string[] = [];
  const undecided: string[] = [];
  let hide = false;
  let deferred = false;
  for (const id of actionIds) {
    const action = matrix.actions.get(id);
    if (action === undefined) throw new Error(`action ${id} is not in the permission matrix`);
    for (const role of ROLES) {
      if (!principal.roles.has(role)) continue;
      const cell = action.cells[role] ?? MISSING;
      if (resource === undefined && cell.when.length > 0) {
        // Without the object a conditional cell cannot be decided here: allow cells defer to the module's filter,
        // conditional deny/undecided cells do not apply.
        if (cell.effect === 'allow') {
          matched.push(id);
          deferred = true;
        }
        continue;
      }
      if (resource !== undefined && !cell.when.every((c) => conditionHolds(c, principal, resource))) continue;
      if (cell.effect === 'allow') matched.push(id);
      else {
        if (cell.effect === 'undecided') undecided.push(`${id}/${role} (${cell.question ?? '?'})`);
        if (cell.denyAs === 404) hide = true;
      }
    }
  }
  if (matched.length > 0) return ok({ allowed: true, deferred, matched, undecided });
  if (hide) return err({ code: 'NOT_FOUND', reason: `denied as 404 by ${actionIds.join(', ')}` });
  return err({
    code: 'NOT_PERMITTED',
    reason:
      undecided.length > 0
        ? `undecided cells deny: ${undecided.join(', ')}`
        : `no allow cell in ${actionIds.join(', ')}`,
  });
}
