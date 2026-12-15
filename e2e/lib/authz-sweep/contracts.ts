// The two sources of the authorization sweep (specs/authz-sweep.spec.ts), read at run time: the permission matrix
// (docs/security/permissions.yaml: roles, conditions, checkOrder, public operations, actions with their cells) and
// the contracts (docs/api/*.yaml: every operation with method, path, x-mish-roles, x-mish-permission, the content
// type and required fields of its request body, and its query parameters). The values of the parameters that switch
// what an operation does (`mode`, `context`, `target`) are chosen per row in matrix.ts and cells.ts. Nothing here talks HTTP: the expected
// answer of every cell is derived from these files by oracle.ts, so a change of the matrix or of a contract changes
// the oracle with it. Pure (Node fs + yaml), unit-tested in contracts.test.ts.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

export const ROLES = ['student', 'teacher', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export interface Cell {
  readonly effect: 'allow' | 'deny' | 'undecided';
  readonly when: readonly string[];
  readonly denyAs?: 404;
}

export interface Action {
  /** `<object>.<action>`, e.g. chapter.read-granted. */
  readonly id: string;
  readonly operations: readonly string[];
  readonly cells: Readonly<Partial<Record<Role, Cell>>>;
}

export interface Matrix {
  readonly conditions: ReadonlySet<string>;
  readonly checkOrder: readonly { readonly step: string; readonly onFail: string }[];
  readonly actions: ReadonlyMap<string, Action>;
  readonly publicOperations: ReadonlySet<string>;
}

/** The parts of a request body the probes need: content type and required fields. */
export interface RequestBody {
  readonly contentType: string;
  readonly required: readonly string[];
}

export interface ContractOperation {
  readonly operationId: string;
  readonly file: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path as the browser calls it, with the gateway prefix: `/api/chapters/{chapterId}`. */
  readonly path: string;
  /** `x-mish-status: planned` (no route yet: every caller gets the router's 404). */
  readonly planned: boolean;
  /** `x-mish-placeholder`: a contract kept for a later issue, also without a route. */
  readonly placeholder: string | null;
  readonly public: boolean;
  /** `x-mish-roles` ([] = any signed-in user); null on public operations. */
  readonly roles: readonly Role[] | null;
  readonly permissions: readonly string[];
  readonly body: RequestBody | null;
  /** Name → required, of the query parameters (planned parameters marked as such). */
  readonly query: Readonly<Record<string, { readonly required: boolean; readonly planned: boolean }>>;
  /** `Idempotency-Key` header: required, optional or not a parameter. */
  readonly idempotencyKey: 'required' | 'optional' | null;
}

const repo = path.resolve(import.meta.dirname, '../../..');
export const MATRIX_FILE = path.join(repo, 'docs/security/permissions.yaml');
export const API_DIR = path.join(repo, 'docs/api');

type Yaml = Record<string, unknown>;
const isObject = (v: unknown): v is Yaml => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseMatrix(text: string): Matrix {
  const raw = parse(text) as Yaml;
  const conditions = new Set(Object.keys((raw['conditions'] as Yaml | undefined) ?? {}));
  const checkOrder = ((raw['checkOrder'] as { step: string; onFail: unknown }[] | undefined) ?? []).map((s) => ({
    step: s.step,
    onFail: String(s.onFail),
  }));
  const actions = new Map<string, Action>();
  for (const [object, def] of Object.entries((raw['objects'] as Yaml | undefined) ?? {})) {
    const defActions = isObject(def) && isObject(def['actions']) ? def['actions'] : {};
    for (const [name, action] of Object.entries(defActions)) {
      if (!isObject(action)) continue;
      const cells: Partial<Record<Role, Cell>> = {};
      for (const [role, cell] of Object.entries((action['cells'] as Yaml | undefined) ?? {})) {
        if (!(ROLES as readonly string[]).includes(role) || !isObject(cell)) continue;
        cells[role as Role] = {
          effect: cell['effect'] as Cell['effect'],
          when: (cell['when'] as string[] | undefined) ?? [],
          ...(cell['denyAs'] === 404 ? { denyAs: 404 as const } : {}),
        };
      }
      const id = `${object}.${name}`;
      actions.set(id, { id, operations: (action['operations'] as string[] | undefined) ?? [], cells });
    }
  }
  return {
    conditions,
    checkOrder,
    actions,
    publicOperations: new Set(Object.keys((raw['public'] as Yaml | undefined) ?? {})),
  };
}

const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;

/** Resolves `$ref`s inside one set of contract files (`./common.yaml#/components/...` or `#/components/...`). */
function resolver(docs: Readonly<Record<string, Yaml>>) {
  const resolve = (node: unknown, file: string, depth = 0): [unknown, string] => {
    if (!isObject(node) || typeof node['$ref'] !== 'string' || depth > 10) return [node, file];
    const [filePart, pointer = ''] = node['$ref'].split('#');
    const target = filePart ? path.basename(filePart) : file;
    let current: unknown = docs[target];
    for (const segment of pointer.split('/').filter(Boolean))
      current = isObject(current) ? current[segment.replaceAll('~1', '/').replaceAll('~0', '~')] : undefined;
    return resolve(current, target, depth + 1);
  };
  return resolve;
}

export function parseContracts(files: Readonly<Record<string, string>>): ContractOperation[] {
  const docs: Record<string, Yaml> = {};
  for (const [file, text] of Object.entries(files)) docs[file] = parse(text) as Yaml;
  const resolve = resolver(docs);
  const requiredOf = (schema: unknown, file: string, depth = 0): string[] => {
    const [node, at] = resolve(schema, file);
    if (!isObject(node) || depth > 4) return [];
    if (Array.isArray(node['allOf'])) return node['allOf'].flatMap((s) => requiredOf(s, at, depth + 1));
    return Array.isArray(node['required']) ? (node['required'] as string[]) : [];
  };
  const operations: ContractOperation[] = [];
  for (const file of Object.keys(docs).sort()) {
    for (const [route, item] of Object.entries((docs[file]!['paths'] as Yaml | undefined) ?? {})) {
      if (!isObject(item)) continue;
      for (const method of METHODS) {
        const op = item[method];
        if (!isObject(op) || typeof op['operationId'] !== 'string') continue;
        const parameters = [...((item['parameters'] as unknown[]) ?? []), ...((op['parameters'] as unknown[]) ?? [])]
          .map((p) => resolve(p, file)[0])
          .filter(isObject);
        const query: Record<string, { required: boolean; planned: boolean }> = {};
        let idempotencyKey: ContractOperation['idempotencyKey'] = null;
        for (const p of parameters) {
          if (p['in'] === 'query')
            query[String(p['name'])] = { required: p['required'] === true, planned: p['x-mish-status'] === 'planned' };
          if (p['in'] === 'header' && String(p['name']).toLowerCase() === 'idempotency-key')
            idempotencyKey = p['required'] === true ? 'required' : 'optional';
        }
        let body: RequestBody | null = null;
        if (op['requestBody'] !== undefined) {
          const [requestBody, at] = resolve(op['requestBody'], file);
          const content = isObject(requestBody) && isObject(requestBody['content']) ? requestBody['content'] : {};
          const contentType = Object.keys(content)[0] ?? 'application/json';
          const media = content[contentType];
          body = { contentType, required: isObject(media) ? requiredOf(media['schema'], at) : [] };
        }
        operations.push({
          operationId: op['operationId'],
          file,
          method: method.toUpperCase() as ContractOperation['method'],
          path: `/api${route}`,
          planned: op['x-mish-status'] === 'planned',
          placeholder: typeof op['x-mish-placeholder'] === 'string' ? op['x-mish-placeholder'] : null,
          public: op['x-mish-public'] === true,
          roles: Array.isArray(op['x-mish-roles']) ? (op['x-mish-roles'] as Role[]) : null,
          permissions: Array.isArray(op['x-mish-permission']) ? (op['x-mish-permission'] as string[]) : [],
          body,
          query,
          idempotencyKey,
        });
      }
    }
  }
  return operations;
}

export function loadMatrix(file = MATRIX_FILE): Matrix {
  return parseMatrix(readFileSync(file, 'utf8'));
}

export function loadContracts(dir = API_DIR): ContractOperation[] {
  const files: Record<string, string> = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.yaml')))
    files[file] = readFileSync(path.join(dir, file), 'utf8');
  return parseContracts(files);
}

/**
 * Agreement of the two sources the oracle needs (the full check is scripts/security/check-matrix.sh): every
 * permission of an operation is an action of the matrix that lists the operation back, and public operations are the
 * matrix's `public:` list. A disagreement would make the oracle guess, so the sweep refuses to start.
 */
export function crossCheck(matrix: Matrix, operations: readonly ContractOperation[]): string[] {
  const problems: string[] = [];
  for (const op of operations) {
    if (op.public !== matrix.publicOperations.has(op.operationId))
      problems.push(`${op.operationId}: public in one source only`);
    for (const id of op.permissions) {
      const action = matrix.actions.get(id);
      if (!action) problems.push(`${op.operationId}: unknown action ${id}`);
      else if (!action.operations.includes(op.operationId)) problems.push(`${op.operationId}: ${id} does not list it`);
    }
  }
  return problems;
}
