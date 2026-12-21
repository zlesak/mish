import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

// zlesak/mish#414 (after #391): every string limit the API puts on a query parameter is the `maxLength` docs/api
// states for it, so the generated client (and the listings' search fields, @mish/api-client query-length.ts) know what
// the server accepts. One guard for every operation and parameter, both ways, without a database:
// - the server side is read from the code: each `@Operation('…')` handler of apps/api, the zod schema its `@Query()`
//   value goes through, and each parameter's string max (`.max(N)`, queryText(N), or a `{1,N}` id pattern), also of
//   the items of a repeated parameter (queryValues);
// - the contract side is each `in: query` parameter of the same operation in docs/api, its `maxLength` (or that of its
//   items), $refs resolved across files;
// - they must be equal; the server's schema must refuse N + 1 characters for that parameter and accept N;
// - the handlers found in the source are checked against Nest's route metadata (every `@Query` argument, no pipes),
//   so a second `@Query` or one this guard cannot read fails instead of being skipped.
// Out of scope: a query read through `@Req()` / `request.query` (a loader, e.g. assessment/loaders.ts quizId) and
// limits other than a string's length (minLength, pattern, enum).

const SRC = path.resolve(__dirname, '../src');
const API = path.resolve(__dirname, '../../../docs/api');

// ---------------------------------------------------------------------------------------------------------------- //
// Contract

type Yaml = Record<string, unknown>;
const docs = new Map<string, Yaml>();
const doc = (file: string): Yaml => {
  let d = docs.get(file);
  if (d === undefined) {
    d = parse(fs.readFileSync(path.join(API, file), 'utf8')) as Yaml;
    docs.set(file, d);
  }
  return d;
};

/** A node with its `$ref`s followed (`./x.yaml#/a/b` or `#/a/b`, relative to `file`), and the file it is in. */
function deref(node: Yaml, file: string): { node: Yaml; file: string } {
  let n = node;
  let f = file;
  while (typeof n['$ref'] === 'string') {
    const [target, pointer = ''] = (n['$ref'] as string).split('#');
    if (target) f = path.normalize(path.join(path.dirname(f), target));
    n = pointer
      .split('/')
      .filter(Boolean)
      .reduce<unknown>((acc, key) => (acc as Yaml)[key], doc(f)) as Yaml;
  }
  return { node: n, file: f };
}

/** The `maxLength` of a string schema, or of the items of an array one; oneOf/anyOf branches must agree. */
function contractMax(schema: Yaml | undefined, file: string): number | undefined {
  if (schema === undefined) return undefined;
  const { node, file: f } = deref(schema, file);
  const branches = (node['oneOf'] ?? node['anyOf'] ?? node['allOf']) as Yaml[] | undefined;
  if (branches !== undefined) {
    const maxima = [...new Set(branches.map((b) => contractMax(b, f)).filter((m) => m !== undefined))];
    if (maxima.length > 1) throw new Error(`branches disagree on maxLength: ${maxima.join(', ')}`);
    return maxima[0];
  }
  if (node['type'] === 'array') return contractMax(node['items'] as Yaml | undefined, f);
  return node['maxLength'] as number | undefined;
}

interface ContractOperation {
  readonly file: string;
  readonly routed: boolean;
  /** Query parameter → its maxLength (undefined: none stated). */
  readonly query: Map<string, number | undefined>;
  /** Query parameters marked `x-mish-status: planned`: refused whatever their value (400 PLANNED), no length yet. */
  readonly planned: Set<string>;
}

function contractOperations(): Map<string, ContractOperation> {
  const ops = new Map<string, ContractOperation>();
  for (const file of fs.readdirSync(API).filter((f) => f.endsWith('.yaml'))) {
    const paths = (doc(file)['paths'] ?? {}) as Record<string, Yaml>;
    for (const item of Object.values(paths)) {
      const shared = (item['parameters'] ?? []) as Yaml[];
      for (const method of ['get', 'put', 'post', 'delete', 'patch']) {
        const op = item[method] as Yaml | undefined;
        if (op === undefined) continue;
        const query = new Map<string, number | undefined>();
        const planned = new Set<string>();
        for (const p of [...shared, ...((op['parameters'] ?? []) as Yaml[])]) {
          const { node, file: f } = deref(p, file);
          // A planned parameter is refused whatever its value (400 PLANNED), so no length applies yet.
          if (node['in'] === 'query' && node['x-mish-status'] === 'planned') planned.add(node['name'] as string);
          else if (node['in'] === 'query') query.set(node['name'] as string, contractMax(node['schema'] as Yaml, f));
        }
        ops.set(op['operationId'] as string, {
          file,
          routed: op['x-mish-status'] !== 'planned' && op['x-mish-placeholder'] === undefined,
          query,
          planned,
        });
      }
    }
  }
  return ops;
}

// ---------------------------------------------------------------------------------------------------------------- //
// Server

/** zod 4 internals: enough of `_zod.def` to walk a query schema. */
interface Def {
  type: string;
  innerType?: z.ZodType;
  in?: z.ZodType;
  out?: z.ZodType;
  element?: z.ZodType;
  shape?: Record<string, z.ZodType>;
  options?: z.ZodType[];
  left?: z.ZodType;
  right?: z.ZodType;
  getter?: () => z.ZodType;
  checks?: { _zod: { def: { check: string; maximum?: number; pattern?: RegExp } } }[];
}
const defOf = (schema: z.ZodType) => (schema as unknown as { _zod: { def: Def } })._zod.def;

/** `^[class]{min,max}$`: the longest string the pattern allows (an id: common.yaml `Id`, maxLength 64). */
const patternMax = (pattern: RegExp) => /^\^\[[^\]]+\]\{\d+,(\d+)\}\$$/.exec(pattern.source)?.[1];

interface StringLimit {
  /** The strictest string max (`.max(N)`, queryText(N), a `{1,N}` pattern); undefined: none. */
  readonly max: number | undefined;
  /** The value is a repeated parameter (an array of strings, queryValues or `@Query('ids')`). */
  readonly repeated: boolean;
}

/** The string limit of a parameter's schema, through optional/default/pipes/arrays. */
function stringLimit(schema: z.ZodType, repeated = false): StringLimit {
  const def = defOf(schema);
  switch (def.type) {
    case 'optional':
    case 'nullable':
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
      return stringLimit(def.innerType!, repeated);
    case 'pipe':
      // preprocess(fn, schema) is transform → schema; schema.transform(fn) is schema → transform.
      return stringLimit(defOf(def.in!).type === 'transform' ? def.out! : def.in!, repeated);
    case 'array':
      return stringLimit(def.element!, true);
    case 'string': {
      const maxima = (def.checks ?? []).flatMap(({ _zod: { def: c } }) => {
        if (c.check === 'max_length' && c.maximum !== undefined) return [c.maximum];
        const fromPattern = c.check === 'string_format' && c.pattern ? patternMax(c.pattern) : undefined;
        return fromPattern === undefined ? [] : [Number(fromPattern)];
      });
      return { max: maxima.length === 0 ? undefined : Math.min(...maxima), repeated };
    }
    case 'union': {
      // Accepts what any member accepts: the longest member limit (none if a member has none).
      const members = def.options!.map((o) => stringLimit(o, repeated));
      const maxima = members.map((m) => m.max);
      return {
        max: maxima.includes(undefined) ? undefined : Math.max(...(maxima as number[])),
        repeated: members.some((m) => m.repeated),
      };
    }
    case 'intersection': {
      // Accepts what both accept: the stricter limit.
      const [l, r] = [stringLimit(def.left!, repeated), stringLimit(def.right!, repeated)];
      const maxima = [l.max, r.max].filter((m) => m !== undefined);
      return { max: maxima.length === 0 ? undefined : Math.min(...maxima), repeated: l.repeated || r.repeated };
    }
    case 'lazy':
      return stringLimit(def.getter!(), repeated);
    case 'number':
    case 'bigint':
    case 'boolean':
    case 'enum':
    case 'literal':
    case 'date':
      return { max: undefined, repeated };
    default:
      // A type this walk does not know might hide a string limit: fail rather than read it as "no limit".
      throw new Error(`query-text-contract: zod type "${def.type}" is not walked, teach stringLimit about it`);
  }
}

interface ServerOperation {
  readonly source: string;
  /** The schema the query goes through, and the parameter it is when the handler reads only one (`@Query('ids')`). */
  readonly schema: z.ZodType;
  readonly parameter: string | undefined;
}

const sourceFiles = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return e.name.endsWith('.ts') && !/\.(test|fixture)\.ts$/.test(e.name) && !e.name.endsWith('.d.ts') ? [p] : [];
  });

/** Where `name` used in `file` comes from: the file itself, or the module it imports it from. */
async function resolveExport(file: string, name: string, source: string): Promise<z.ZodType> {
  const imported = [...source.matchAll(/import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*'([^']+)'/g)].find(([, names]) =>
    names!.split(',').some(
      (n) =>
        n
          .trim()
          .split(/\s+as\s+/)
          .pop() === name,
    ),
  );
  const from = imported === undefined ? file : path.resolve(path.dirname(file), imported[2]!);
  const exported = ((await import(from)) as Record<string, unknown>)[name];
  if (exported === undefined) throw new Error(`${path.relative(SRC, file)}: export ${name} so this guard can read it`);
  return exported as z.ZodType;
}

/**
 * Each `@Operation('…')` handler that takes `@Query()`: the schema its query value goes through, found in the handler
 * as `schema.safeParse(raw…)`, `parse…(schema, raw)`, or a local `parse…(raw)` function of the file that does one of
 * those. A handler that reads its query in a way this does not recognise fails the guard (it must not be skipped).
 */
async function serverOperations(): Promise<Map<string, ServerOperation>> {
  const ops = new Map<string, ServerOperation>();
  for (const file of sourceFiles(path.join(SRC, 'modules'))) {
    const source = fs.readFileSync(file, 'utf8');
    const starts = [...source.matchAll(/@(?:Operation|Public)\('(\w+)'/g)];
    for (const [i, start] of starts.entries()) {
      const handler = source.slice(start.index, starts[i + 1]?.index ?? source.length);
      const queries = handler.match(/@Query\(/g)?.length ?? 0;
      if (queries === 0) continue;
      const opId = start[1]!;
      const query = /@Query\(\s*(?:'(\w+)'\s*)?\)\s*(\w+)/.exec(handler);
      if (queries > 1 || query === null)
        throw new Error(`${opId}: one plain @Query() or @Query('name') per handler, without a pipe (${queries} found)`);
      const [, parameter, raw] = query;
      const uses = (text: string) => [
        ...[...text.matchAll(new RegExp(`(\\w+)\\s*\\.safeParse\\([^;]*\\b${raw}\\b`, 'g'))].map((m) => m[1]!),
        ...[...text.matchAll(new RegExp(`\\w+\\(\\s*(\\w+)\\s*,\\s*${raw}\\s*,?\\s*\\)`, 'g'))].map((m) => m[1]!),
      ];
      let names = uses(handler);
      if (names.length === 0) {
        // A local function of the file takes the raw query: the schema is the one it parses.
        const local = new RegExp(`(\\w+)\\(\\s*${raw}\\s*,?\\s*\\)`).exec(handler)?.[1];
        const body =
          local &&
          new RegExp(`^(?:export )?function ${local}\\(\\s*(\\w+)[\\s\\S]*?\\{([\\s\\S]*?)^\\}`, 'm').exec(source);
        if (body)
          names = [...body[2]!.matchAll(new RegExp(`(\\w+)\\s*\\.safeParse\\(\\s*${body[1]}\\s*,?\\s*\\)`, 'g'))].map(
            (m) => m[1]!,
          );
      }
      if (names.length !== 1) throw new Error(`${opId}: cannot tell which schema reads its query (${names.join()})`);
      ops.set(opId, {
        source: path.relative(SRC, file),
        schema: await resolveExport(file, names[0]!, source),
        parameter,
      });
    }
  }
  return ops;
}

interface RouteQuery {
  /** `@Query('name')`'s name; undefined for the whole query. */
  readonly data: string | undefined;
  readonly pipes: number;
}

/**
 * What Nest itself knows, independent of the source scan: every handler of the exported classes of the files under
 * modules/ that declare a `@Controller(` (operationId of `@Operation` or `@Public`, else `Class.method` → its `@Query`
 * arguments, from ROUTE_ARGS_METADATA), the way check-order.test.ts reads it from the app. Only controller files are
 * imported: other modules may run code on import (models/processing/convert/worker.ts starts a worker thread). A
 * handler in a file without `@Controller(` would still fail the test, as a declared operation Nest does not know.
 */
async function routeQueries(): Promise<Map<string, RouteQuery[]>> {
  const routes = new Map<string, RouteQuery[]>();
  for (const file of sourceFiles(path.join(SRC, 'modules'))) {
    if (!fs.readFileSync(file, 'utf8').includes('@Controller(')) continue;
    for (const exported of Object.values((await import(file)) as Record<string, unknown>)) {
      if (typeof exported !== 'function') continue;
      const prototype = exported.prototype as Record<string, unknown> | undefined;
      if (prototype === undefined) continue;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        // The descriptor's value, not prototype[name]: reading a getter on a bare prototype would run it.
        const handler = Object.getOwnPropertyDescriptor(prototype, name)?.value as unknown;
        if (name === 'constructor' || typeof handler !== 'function') continue;
        const op = Reflect.getMetadata('mish:operation', handler) as { operationId?: string } | undefined;
        const id = op?.operationId ?? (Reflect.getMetadata('mish:public-operation', handler) as string | undefined);
        const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, exported, name) ?? {}) as Record<
          string,
          { data?: unknown; pipes?: unknown[] }
        >;
        const queries = Object.entries(args)
          .filter(([key]) => key.split(':')[0] === String(RouteParamtypes.QUERY))
          .map(([, a]) => ({ data: typeof a.data === 'string' ? a.data : undefined, pipes: a.pipes?.length ?? 0 }));
        // A method without an operation id is kept too (as Class.method): a query on it is one the scan cannot see.
        const key = id ?? `${exported.name}.${name}`;
        if (id === undefined && queries.length === 0) continue;
        routes.set(key, [...(routes.get(key) ?? []), ...queries]);
      }
    }
  }
  return routes;
}

/** Parameter → string limit of the server's schema for an operation. */
function serverQuery(op: ServerOperation): Map<string, StringLimit> {
  if (op.parameter !== undefined) return new Map([[op.parameter, stringLimit(op.schema)]]);
  const shape = defOf(op.schema).shape;
  if (shape === undefined) throw new Error(`${op.source}: the query schema is not a z.object`);
  return new Map(Object.entries(shape).map(([name, s]) => [name, stringLimit(s)]));
}

/** Whether `value` for `parameter` gives an issue at that parameter (other parameters may be missing). */
function refuses(op: ServerOperation, parameter: string, value: string, repeated: boolean): boolean {
  const v = repeated ? [value] : value;
  const result = op.parameter === undefined ? op.schema.safeParse({ [parameter]: v }) : op.schema.safeParse(v);
  if (result.success) return false;
  return result.error.issues.some((i) => op.parameter !== undefined || i.path[0] === parameter);
}

// ---------------------------------------------------------------------------------------------------------------- //

describe('#414 query string limits: server = docs/api', async () => {
  const contract = contractOperations();
  const server = await serverOperations();

  it('finds the query schema of every routed operation the contract gives query parameters', () => {
    const missing = [...contract]
      .filter(([id, op]) => op.routed && op.query.size > 0 && !server.has(id))
      .map(([id]) => id);
    expect(missing).toEqual([]);
    // Sanity: the walk sees the listings, the search, the people searches and the one-parameter batch read.
    expect([...server.keys()]).toEqual(
      expect.arrayContaining([
        'listChapters',
        'listQuizResults',
        'searchChapters',
        'searchStudents',
        'listModelsByIds',
      ]),
    );
  });

  it("the source scan agrees with Nest's route metadata: one plain @Query per handler, the same parameter", async () => {
    const routes = await routeQueries();
    // Every `@Operation('…')` / `@Public('…')` in the source is a handler Nest knows (an unexported controller would hide its queries).
    const declared = sourceFiles(path.join(SRC, 'modules')).flatMap((f) =>
      [...fs.readFileSync(f, 'utf8').matchAll(/@(?:Operation|Public)\('(\w+)'/g)].map((m) => m[1]!),
    );
    expect(declared.filter((id) => !routes.has(id))).toEqual([]);
    const fromRoutes = [...routes]
      .filter(([, queries]) => queries.length > 0)
      .map(([id, queries]) => `${id} ${queries.map((q) => `${q.data ?? '*'}${q.pipes > 0 ? ' +pipe' : ''}`).join()}`)
      .sort();
    const fromSource = [...server].map(([id, op]) => `${id} ${op.parameter ?? '*'}`).sort();
    expect(fromRoutes).toEqual(fromSource);
  });

  it('every handler with a query belongs to an operation of the contract', () => {
    expect([...server.keys()].filter((id) => !contract.has(id))).toEqual([]);
  });

  const rows = [...server].flatMap(([id, op]) => {
    const want = contract.get(id)?.query ?? new Map<string, number | undefined>();
    const have = new Map([...serverQuery(op)].filter(([name]) => !contract.get(id)?.planned.has(name)));
    // Every parameter the server limits, and every one the contract limits (a stated limit the server lacks is drift).
    const names = [
      ...new Set([
        ...[...have].filter(([, l]) => l.max !== undefined).map(([n]) => n),
        ...[...want].filter(([, m]) => m !== undefined).map(([n]) => n),
      ]),
    ];
    return names.map((name) => ({ id, name, server: have.get(name), contract: want.get(name), op }));
  });

  it.each(rows.map((r) => [`${r.id} ${r.name}`, r] as const))('%s', (_, r) => {
    const max = r.server?.max;
    expect(r.contract, `${contractOf(r.id)} ${r.id} ${r.name} maxLength (server: ${r.op.source})`).toBe(max);
    if (max === undefined) return;
    const repeated = r.server!.repeated;
    expect(refuses(r.op, r.name, 'x'.repeat(max + 1), repeated), 'refuses one character more').toBe(true);
    expect(refuses(r.op, r.name, 'x'.repeat(max), repeated), 'accepts the limit').toBe(false);
  });

  function contractOf(id: string): string {
    return contract.get(id)?.file ?? '(no operation)';
  }
});
