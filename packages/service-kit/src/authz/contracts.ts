import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { requiredRoles } from './engine';
import { routeOfContractPath, type PermissionMatrix } from './matrix';

const METHODS = new Set(['get', 'put', 'post', 'delete', 'patch', 'head', 'options', 'trace']);

export interface ContractOperation {
  readonly operationId: string;
  readonly file: string;
  readonly roles: readonly string[] | undefined;
  readonly permissions: readonly string[] | undefined;
  /** `x-mish-public: true`: takes no token; must be in the matrix `public:` list and carry no roles/permissions. */
  readonly public: boolean;
  /** Upper-case HTTP method and the contract path (e.g. POST /rum). */
  readonly method: string;
  readonly path: string;
}

/** Every operation in docs/api/*.yaml with its x-mish-roles and x-mish-permission. */
export function loadContractOperations(apiDir: string): ContractOperation[] {
  const ops: ContractOperation[] = [];
  for (const file of fs
    .readdirSync(apiDir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()) {
    const doc = parse(fs.readFileSync(path.join(apiDir, file), 'utf8')) as {
      paths?: Record<string, Record<string, unknown>>;
    };
    for (const [route, item] of Object.entries(doc.paths ?? {})) {
      for (const [method, op] of Object.entries(item ?? {})) {
        if (!METHODS.has(method) || typeof op !== 'object' || op === null) continue;
        const o = op as Record<string, unknown>;
        if (typeof o['operationId'] !== 'string') continue;
        ops.push({
          operationId: o['operationId'],
          file,
          roles: Array.isArray(o['x-mish-roles']) ? (o['x-mish-roles'] as string[]) : undefined,
          permissions: Array.isArray(o['x-mish-permission']) ? (o['x-mish-permission'] as string[]) : undefined,
          public: o['x-mish-public'] === true,
          method: method.toUpperCase(),
          path: route,
        });
      }
    }
  }
  return ops;
}

export interface ConsistencyReport {
  readonly operations: number;
  readonly actions: number;
  readonly cells: number;
  readonly undecided: number;
  readonly errors: readonly string[];
}

/**
 * The matrix and the contracts must agree (docs/security/README.md "Vazba na kontrakty"): every operation's
 * x-mish-permission names existing actions and each of those actions lists the operation back; x-mish-roles equals the
 * role gate computed from the matrix (roles with an allow or undecided cell, [] when that is every role). Public
 * operations (x-mish-public, R23) are exactly the matrix `public:` list and carry neither extension.
 */
export function checkConsistency(matrix: PermissionMatrix, ops: readonly ContractOperation[]): ConsistencyReport {
  const errors: string[] = [];
  const byId = new Map<string, ContractOperation>();
  for (const op of ops) {
    if (byId.has(op.operationId)) errors.push(`${op.operationId}: duplicate operationId (${op.file})`);
    byId.set(op.operationId, op);
  }
  for (const action of matrix.actions.values()) {
    for (const opId of action.operations) {
      const op = byId.get(opId);
      if (op === undefined) errors.push(`${action.id}: operation ${opId} is not in docs/api`);
      else if (!(op.permissions ?? []).includes(action.id))
        errors.push(`${action.id}: ${opId} does not list it in x-mish-permission`);
    }
  }
  for (const opId of matrix.publicOperations) {
    const op = byId.get(opId);
    if (op === undefined) errors.push(`public ${opId}: operation is not in docs/api`);
    else if (!op.public) errors.push(`${opId} (${op.file}): in the matrix public list but not x-mish-public`);
    else {
      const route = matrix.publicRoutes.get(opId);
      if (route !== undefined && (route.method !== op.method || route.path !== routeOfContractPath(op.path))) {
        errors.push(
          `${opId} (${op.file}): matrix public says ${route.method} /${route.path}, contract has ${op.method} ${op.path}`,
        );
      }
    }
  }
  for (const op of ops) {
    const where = `${op.operationId} (${op.file})`;
    if (op.public) {
      if (!matrix.publicOperations.has(op.operationId))
        errors.push(`${where}: x-mish-public but not in the matrix public list`);
      if (op.roles !== undefined || op.permissions !== undefined)
        errors.push(`${where}: public operation must not have x-mish-roles or x-mish-permission`);
      continue;
    }
    if (op.roles === undefined) errors.push(`${where}: missing x-mish-roles`);
    if (op.permissions === undefined || op.permissions.length === 0) {
      errors.push(`${where}: missing x-mish-permission`);
      continue;
    }
    let known = true;
    for (const id of op.permissions) {
      const action = matrix.actions.get(id);
      if (action === undefined) {
        errors.push(`${where}: unknown action ${id}`);
        known = false;
      } else if (!action.operations.includes(op.operationId)) {
        errors.push(`${where}: action ${id} does not list the operation`);
        known = false;
      }
    }
    if (!known || op.roles === undefined) continue;
    const expected = requiredRoles(matrix, op.operationId);
    const actual = [...op.roles].sort();
    if (actual.join() !== [...expected].sort().join()) {
      errors.push(`${where}: x-mish-roles [${op.roles.join(', ')}] != matrix [${expected.join(', ')}]`);
    }
  }
  const cells = [...matrix.actions.values()].flatMap((a) => Object.values(a.cells));
  return {
    operations: ops.length,
    actions: matrix.actions.size,
    cells: cells.length,
    undecided: cells.filter((c) => c?.effect === 'undecided').length,
    errors,
  };
}
