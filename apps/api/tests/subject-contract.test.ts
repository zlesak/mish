import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { SUBJECT_MAX_LENGTH } from '@mish/service-kit';

// #951: every subject (`sub`) a request names is limited in docs/api to the one SUBJECT_MAX_LENGTH the server applies
// (query parameters are also compared with the server's schemas by query-text-contract.test.ts).

const API = path.resolve(__dirname, '../../../docs/api');
const NAMES = /^(userIds?|ownerIds?|creatorId|memberIds?|studentIds?|sub)$/;

type Yaml = Record<string, unknown>;
const load = (file: string) => parse(fs.readFileSync(path.join(API, file), 'utf8')) as Yaml;
const docs = new Map(
  fs
    .readdirSync(API)
    .filter((f) => f.endsWith('.yaml'))
    .map((f) => [f, load(f)]),
);

function deref(node: Yaml, file: string): { node: Yaml; file: string } {
  if (typeof node['$ref'] !== 'string') return { node, file };
  const [target, pointer = ''] = node['$ref'].split('#');
  const next = target ? path.normalize(path.join(path.dirname(file), target)) : file;
  const found = pointer
    .split('/')
    .filter(Boolean)
    .reduce<unknown>((acc, key) => (acc as Yaml)[key], docs.get(next)) as Yaml;
  return deref(found, next);
}

const branches = (node: Yaml) => (node['oneOf'] ?? node['anyOf'] ?? node['allOf'] ?? []) as Yaml[];

const isString = ({ type }: Yaml) => type === undefined || (Array.isArray(type) ? type : [type]).includes('string');

/** The maxLength of every string a schema of a subject admits (arrays and alternatives included). */
function maxima(schema: Yaml, file: string): unknown[] {
  const { node, file: f } = deref(schema, file);
  if (branches(node).length > 0) return branches(node).flatMap((b) => maxima(b, f));
  if (node['type'] === 'array') return maxima(node['items'] as Yaml, f);
  // An alternative that is no string (`null`, a number) has no length.
  return isString(node) ? [node['maxLength']] : [];
}

/** `where → maxima` of the subject-named properties anywhere below a request body schema. */
function bodySubjects(schema: Yaml, file: string, where: string, above = new Set<Yaml>()): [string, unknown[]][] {
  const { node, file: f } = deref(schema, file);
  // A schema inside itself (a tree) names nothing new.
  if (above.has(node)) return [];
  const within = new Set([...above, node]);
  const own = Object.entries((node['properties'] ?? {}) as Record<string, Yaml>).flatMap(([name, value]) =>
    NAMES.test(name)
      ? [[`${where}.${name}`, maxima(value, f)] as [string, unknown[]]]
      : bodySubjects(value, f, `${where}.${name}`, within),
  );
  const nested = [...branches(node), ...(node['items'] === undefined ? [] : [node['items'] as Yaml])];
  return [...own, ...nested.flatMap((n) => bodySubjects(n, f, where, within))];
}

function requestSubjects(): [string, unknown[]][] {
  const found: [string, unknown[]][] = [];
  for (const [file, doc] of docs) {
    for (const item of Object.values((doc['paths'] ?? {}) as Record<string, Yaml>)) {
      for (const method of ['get', 'put', 'post', 'delete', 'patch']) {
        const op = item[method] as Yaml | undefined;
        if (op === undefined) continue;
        const id = op['operationId'] as string;
        for (const p of [item, op].flatMap((o) => (o['parameters'] ?? []) as Yaml[])) {
          const { node, file: f } = deref(p, file);
          if (NAMES.test(node['name'] as string))
            found.push([`${id} ${node['name'] as string}`, maxima(node['schema'] as Yaml, f)]);
        }
        const body = op['requestBody'] as Yaml | undefined;
        if (body === undefined) continue;
        const { node, file: f } = deref(body, file);
        for (const media of Object.values((node['content'] ?? {}) as Record<string, Yaml>))
          found.push(...bodySubjects(media['schema'] as Yaml, f, id));
      }
    }
  }
  return found;
}

describe('#951 the subject limit: docs/api = the server', () => {
  const subjects = requestSubjects();

  it('finds the inputs of every kind: path, query, body and nested body', () => {
    expect(subjects.map(([where]) => where)).toEqual(
      expect.arrayContaining([
        'removeGroupMember userId',
        'listChapters ownerId',
        'updateCourse.ownerIds',
        'createCourseAccessGrant.target.userId',
        'publishChapter.access.targets.userId',
      ]),
    );
  });

  it.each(subjects)('%s', (_, found) => {
    expect(found.length).toBeGreaterThan(0);
    expect([...new Set(found)]).toEqual([SUBJECT_MAX_LENGTH]);
  });
});
