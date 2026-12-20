import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/testing/repo';
import { loadMatrix, MatrixError, parseMatrix } from '../../src/authz/matrix';

const sample = fs.readFileSync(path.join(__dirname, '__fixtures__/sample-matrix.yaml'), 'utf8');

describe('permission matrix loader', () => {
  it('loads docs/security/permissions.yaml (the default path when running from source)', () => {
    const m = loadMatrix();
    expect(m.actions.size).toBeGreaterThanOrEqual(70);
    expect(m.actions.get('chapter.edit-others')?.cells.admin).toEqual({ effect: 'allow', when: ['not-owner'] });
    // ADR 0010 R106 (#394): the co-author's action too.
    expect(m.operations.get('updateChapter')).toEqual([
      'chapter.edit-own',
      'chapter.edit-others',
      'chapter.edit-collaborator',
    ]);
    // ADR 0005: publishing is its own operation, not a change of `state` in updateChapter.
    expect(m.operations.get('publishChapter')).toEqual(['chapter.publish-own', 'chapter.publish-others']);
  });

  it('lists the operations that take no token (public), apart from every action', () => {
    const m = parseMatrix(sample);
    expect([...m.publicOperations]).toEqual(['ingestSamples']);
    expect(m.publicRoutes.get('ingestSamples')).toEqual({ method: 'POST', path: 'samples/ingest' });
    expect(m.operations.has('ingestSamples')).toBe(false);
  });

  it('the repository matrix is the one the kit ships (dist copies docs/security/permissions.yaml)', () => {
    expect(loadMatrix(path.join(REPO_ROOT, 'docs/security/permissions.yaml')).actions.size).toBe(
      loadMatrix().actions.size,
    );
  });

  it.each([
    ['an unknown condition', sample.replace('when: [published]', 'when: [publishd]'), /unknown condition publishd/],
    ['an undecided cell without a question', sample.replace(', question: Q1', ''), /undecided without question/],
    ['an unknown question', sample.replace('question: Q1', 'question: Q9'), /unknown question Q9/],
    [
      'an unknown role',
      sample.replace('admin: { effect: allow }\n      read-draft', 'root: { effect: allow }\n      read-draft'),
      /unknown role root/,
    ],
    [
      'a cell for anonymous',
      sample.replace('student: { effect: allow, when: [published] }', 'anonymous: { effect: allow }'),
      /anonymous/,
    ],
    ['an unknown effect', sample.replace('effect: deny, when: [draft]', 'effect: maybe, when: [draft]'), /effect/],
    [
      'a public operation that is also in an action',
      sample.replace('operations: [reviewSample]', 'operations: [reviewSample, ingestSamples]'),
      /public operation ingestSamples is also in sample\.review/,
    ],
    [
      'a public operation without its method and path',
      sample.replace('    method: POST\n    path: /samples/ingest\n', ''),
      /public\.ingestSamples\.method/,
    ],
    [
      'a public operation with a path that is not a contract path',
      sample.replace('path: /samples/ingest', 'path: samples/ingest?x=1'),
      /public\.ingestSamples\.path/,
    ],
    ['a public operation without its basis', sample.replace('    basis: [R23]\n', ''), /public\.ingestSamples\.basis/],
    ['validation before authorization', sample.replace('step: load', 'step: validate-early'), /checkOrder/],
  ])('refuses a matrix with %s (fail fast at startup)', (_, text, message) => {
    expect(() => parseMatrix(text)).toThrow(MatrixError);
    expect(() => parseMatrix(text)).toThrow(message);
  });
});
