import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { ROLES, type Role } from '../auth/principal';

/**
 * The permission matrix (docs/security/permissions.yaml, #111) is the single source of truth: the kit loads it as data
 * at startup and decides from it; nothing about who may do what is written in code. Format: docs/security/README.md.
 */
const cellSchema = z.strictObject({
  effect: z.enum(['allow', 'deny', 'undecided']),
  when: z.array(z.string()).optional(),
  denyAs: z.literal(404).optional(),
  question: z.string().optional(),
  note: z.string().optional(),
});

const actionSchema = z.strictObject({
  operations: z.array(z.string()),
  contractGap: z.string().optional(),
  basis: z.array(z.string()).optional(),
  cells: z.record(z.string(), cellSchema),
  note: z.string().optional(),
  change: z.string().optional(),
});

/**
 * An operation that takes no token (R23: RUM via sendBeacon, which cannot send Authorization). It is not a cell:
 * anonymous still may not do anything the matrix decides; the entry records why the route is open and what limits it.
 */
const publicOperationSchema = z.strictObject({
  /** The contract operation's method and path (docs/api, without /api): the one route @Public(op) may bind. */
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
  path: z.string().regex(/^(\/([A-Za-z0-9_-]+|\{[A-Za-z][A-Za-z0-9]*\}))+$/),
  basis: z.array(z.string()).min(1),
  mitigations: z.array(z.string()).min(1),
  note: z.string().optional(),
});

const matrixSchema = z.object({
  schemaVersion: z.literal(1),
  roles: z.record(z.string(), z.unknown()),
  conditions: z.record(z.string(), z.object({ description: z.string() }).loose()),
  checkOrder: z.array(z.object({ step: z.string(), onFail: z.union([z.string(), z.number()]) })),
  questions: z.record(z.string(), z.unknown()),
  public: z.record(z.string(), publicOperationSchema).default({}),
  objects: z.record(
    z.string(),
    z.object({ contract: z.string().nullish(), actions: z.record(z.string(), actionSchema) }),
  ),
});

export type Effect = 'allow' | 'deny' | 'undecided';

export interface Cell {
  readonly effect: Effect;
  readonly when: readonly string[];
  readonly denyAs?: 404;
  readonly question?: string;
}

export interface Action {
  /** `<object>.<action>`, e.g. chapter.edit-others. */
  readonly id: string;
  readonly object: string;
  readonly operations: readonly string[];
  /** Only roles with a cell; a missing role is deny (README). */
  readonly cells: Readonly<Partial<Record<Role, Cell>>>;
}

export interface PermissionMatrix {
  readonly conditions: ReadonlySet<string>;
  readonly questions: ReadonlySet<string>;
  readonly actions: ReadonlyMap<string, Action>;
  /** operationId → matrix actions that cover it (the reverse of `operations`). */
  readonly operations: ReadonlyMap<string, readonly string[]>;
  /** operationIds that take no token (`public:`, x-mish-public in docs/api); never part of an action. */
  readonly publicOperations: ReadonlySet<string>;
  /** operationId → its one route, as Nest sees it: method and path without the leading slash, `{id}` → `:id`. */
  readonly publicRoutes: ReadonlyMap<string, PublicRoute>;
  /** The checkOrder steps as written; the kit enforces them in this order (AUTH-021, R10). */
  readonly checkOrder: readonly string[];
}

export interface PublicRoute {
  readonly method: string;
  readonly path: string;
}

/** `/samples/{id}` (contract) → `samples/:id` (Nest route path without the global prefix). */
export function routeOfContractPath(path: string): string {
  return path
    .split('/')
    .filter((p) => p !== '')
    .map((p) => p.replace(/^\{(.+)\}$/, ':$1'))
    .join('/');
}

export class MatrixError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(`Invalid permission matrix: ${problems.join('; ')}`);
    this.name = 'MatrixError';
  }
}

/**
 * The order the kit implements (token → method gate → media type → guard → loader → condition → validation pipe →
 * write). The matrix must agree.
 */
export const ENFORCED_CHECK_ORDER = [
  'authenticate',
  'method',
  'media-type',
  'role',
  'load',
  'condition',
  'validate',
  'write',
] as const;

/** Parses and cross-checks the matrix; any inconsistency stops the app (fail fast, like the config). */
export function parseMatrix(text: string): PermissionMatrix {
  const parsed = matrixSchema.safeParse(parse(text));
  if (!parsed.success) {
    throw new MatrixError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const raw = parsed.data;
  const problems: string[] = [];
  const conditions = new Set(Object.keys(raw.conditions));
  const questions = new Set(Object.keys(raw.questions));
  const actions = new Map<string, Action>();
  const operations = new Map<string, string[]>();

  for (const role of ROLES) if (!(role in raw.roles)) problems.push(`roles: missing ${role}`);
  const checkOrder = raw.checkOrder.map((s) => s.step);
  if (checkOrder.join() !== ENFORCED_CHECK_ORDER.join()) {
    problems.push(`checkOrder ${checkOrder.join(' → ')} differs from the enforced ${ENFORCED_CHECK_ORDER.join(' → ')}`);
  }

  for (const [object, def] of Object.entries(raw.objects)) {
    for (const [name, action] of Object.entries(def.actions)) {
      const id = `${object}.${name}`;
      const cells: Partial<Record<Role, Cell>> = {};
      for (const [role, cell] of Object.entries(action.cells)) {
        if (role === 'anonymous') {
          problems.push(`${id}: anonymous may not have cells (AUTH-017)`);
          continue;
        }
        if (!(ROLES as readonly string[]).includes(role)) {
          problems.push(`${id}: unknown role ${role}`);
          continue;
        }
        for (const c of cell.when ?? []) if (!conditions.has(c)) problems.push(`${id}.${role}: unknown condition ${c}`);
        if (cell.question !== undefined && !questions.has(cell.question)) {
          problems.push(`${id}.${role}: unknown question ${cell.question}`);
        }
        if (cell.effect === 'undecided' && cell.question === undefined)
          problems.push(`${id}.${role}: undecided without question`);
        if (cell.denyAs !== undefined && cell.effect === 'allow')
          problems.push(`${id}.${role}: denyAs on an allow cell`);
        cells[role as Role] = {
          effect: cell.effect,
          when: cell.when ?? [],
          ...(cell.denyAs === undefined ? {} : { denyAs: cell.denyAs }),
          ...(cell.question === undefined ? {} : { question: cell.question }),
        };
      }
      actions.set(id, { id, object, operations: action.operations, cells });
      for (const op of action.operations) operations.set(op, [...(operations.get(op) ?? []), id]);
    }
  }
  const publicOperations = new Set(Object.keys(raw.public));
  const publicRoutes = new Map(
    Object.entries(raw.public).map(([op, p]) => [op, { method: p.method, path: routeOfContractPath(p.path) }]),
  );
  for (const op of publicOperations) {
    for (const id of operations.get(op) ?? []) problems.push(`public operation ${op} is also in ${id}`);
  }
  if (problems.length > 0) throw new MatrixError(problems);
  return { conditions, questions, actions, operations, publicOperations, publicRoutes, checkOrder };
}

/** dist/permissions.yaml (copied at build), or the repository's docs/ when running from source (tests). */
export function defaultMatrixPath(): string {
  const candidates = [
    path.resolve(__dirname, '..', 'permissions.yaml'),
    path.resolve(__dirname, '..', '..', '..', '..', 'docs', 'security', 'permissions.yaml'),
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (found === undefined) throw new MatrixError([`permissions.yaml not found in ${candidates.join(', ')}`]);
  return found;
}

export function loadMatrix(file: string = defaultMatrixPath()): PermissionMatrix {
  return parseMatrix(fs.readFileSync(file, 'utf8'));
}
