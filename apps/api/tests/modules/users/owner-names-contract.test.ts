import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { INTERCEPTORS_METADATA } from '@nestjs/common/constants';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { OPERATION_KEY, type OperationMetadata } from '../../../../../packages/service-kit/src/nest/decorators';
import { OwnerNamesInterceptor } from '../../../src/modules/users';

// Every operation of docs/api whose answer holds an owned item with a `creatorName` names its owner by the one rule
// (OwnerNamesInterceptor), and holds the item where the interceptor looks.

const SRC = path.resolve(__dirname, '../../../src/modules');
const API = path.resolve(__dirname, '../../../../../docs/api');

/** Keys of an answer the interceptor goes through; arrays are transparent. */
const WALKED = ['elements', 'chapter'];
/** Groups have a creator and an owner too, but are not content; their answers name the owner themselves. */
const GROUPS = /Group/;

type Yaml = Record<string, unknown>;
const docs = new Map<string, Yaml>();
const doc = (file: string): Yaml => {
  if (!docs.has(file)) docs.set(file, parse(fs.readFileSync(path.join(API, file), 'utf8')) as Yaml);
  return docs.get(file)!;
};

interface Found {
  readonly keys: readonly string[];
  readonly schema: string;
}

/** The places under `node` that hold an object with `creatorName` and `ownerId`/`ownerIds`. */
function owned(node: Yaml, file: string, keys: readonly string[], named: string, seen: readonly Yaml[]): Found[] {
  const properties: Record<string, Yaml> = {};
  const nested: Found[] = [];
  const merge = (n: Yaml, f: string, name: string, path_: readonly Yaml[]): void => {
    if (path_.includes(n)) return;
    const ref = n['$ref'];
    if (typeof ref === 'string') {
      const [target, pointer = ''] = ref.split('#');
      const to = target ? path.normalize(target) : f;
      const parts = pointer.split('/').filter(Boolean);
      const found = parts.reduce<Yaml>((o, part) => o[part] as Yaml, doc(to));
      return merge(found, to, parts.at(-1)!, [...path_, n]);
    }
    for (const part of [n['allOf'], n['oneOf'], n['anyOf']].flatMap((list) => (list as Yaml[] | undefined) ?? []))
      merge(part, f, name, [...path_, n]);
    if (n['items']) nested.push(...owned(n['items'] as Yaml, f, keys, name, [...path_, n]));
    for (const [key, value] of Object.entries((n['properties'] as Record<string, Yaml> | undefined) ?? {})) {
      properties[key] = value;
      nested.push(...owned(value, f, [...keys, key], name, [...path_, n]));
    }
  };
  merge(node, file, named, seen);
  const item = 'creatorName' in properties && ('ownerId' in properties || 'ownerIds' in properties);
  return item ? [{ keys, schema: named }, ...nested] : nested;
}

function operations(): Map<string, Found[]> {
  const result = new Map<string, Found[]>();
  for (const file of fs.readdirSync(API).filter((f) => f.endsWith('.yaml'))) {
    const paths = (doc(file)['paths'] ?? {}) as Record<string, Record<string, Yaml>>;
    for (const operation of Object.values(paths).flatMap((p) => Object.values(p))) {
      const id = operation['operationId'] as string | undefined;
      if (id === undefined) continue;
      const responses = (operation['responses'] ?? {}) as Record<string, Yaml>;
      const found = Object.entries(responses)
        .filter(([status]) => status.startsWith('2'))
        .flatMap(([, response]) => {
          const content = response['content'] as Record<string, { schema?: Yaml }> | undefined;
          const schema = content?.['application/json']?.schema;
          return schema ? owned(schema, file, [], id, []) : [];
        })
        .filter((f) => !GROUPS.test(f.schema));
      if (found.length > 0) result.set(id, found);
    }
  }
  return result;
}

const controllers = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return controllers(p);
    return e.name.endsWith('.controller.ts') ? [p] : [];
  });

/** The operations whose handler (or its controller) has the interceptor. */
async function intercepted(): Promise<Set<string>> {
  const result = new Set<string>();
  const has = (target: object): boolean =>
    ((Reflect.getMetadata(INTERCEPTORS_METADATA, target) ?? []) as unknown[]).includes(OwnerNamesInterceptor);
  for (const file of controllers(SRC)) {
    const exported = Object.values((await import(file)) as Record<string, unknown>);
    for (const type of exported.filter((e): e is { prototype: object } => typeof e === 'function')) {
      for (const name of Object.getOwnPropertyNames(type.prototype)) {
        const handler = Object.getOwnPropertyDescriptor(type.prototype, name)!.value as object;
        if (typeof handler !== 'function') continue;
        const operation = Reflect.getMetadata(OPERATION_KEY, handler) as OperationMetadata | undefined;
        if (operation && (has(type) || has(handler))) result.add(operation.operationId);
      }
    }
  }
  return result;
}

describe('answers holding the creator of an item', () => {
  it('come from handlers that name the owner, in places the naming reaches', async () => {
    const answers = operations();
    // The walk of the contract finds what it is meant to guard.
    expect([...answers.keys()]).toEqual(
      expect.arrayContaining(['listChapters', 'searchChapters', 'publishChapter', 'listModels', 'getCourse']),
    );
    const named = await intercepted();
    expect([...answers.keys()].filter((id) => !named.has(id))).toEqual([]);
    const unreached = [...answers].filter(([, found]) => found.some((f) => f.keys.some((k) => !WALKED.includes(k))));
    expect(unreached.map(([id]) => id)).toEqual([]);
  });
});
