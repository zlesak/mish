import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../testing/repo';
import { loadMatrix, MatrixError, parseMatrix } from './matrix';

const sample = fs.readFileSync(path.join(__dirname, '__fixtures__/sample-matrix.yaml'), 'utf8');

describe('permission matrix loader', () => {
  it('loads docs/security/permissions.yaml (the default path when running from source)', () => {
    const m = loadMatrix();
    expect(m.actions.size).toBeGreaterThanOrEqual(70);
    expect(m.actions.get('chapter.edit-others')?.cells.admin).toEqual({ effect: 'allow', when: ['not-owner'] });
    expect(m.operations.get('updateChapter')).toEqual([
      'chapter.edit-own',
      'chapter.edit-others',
      'chapter.publish-own',
      'chapter.publish-others',
    ]);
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
    ['validation before authorization', sample.replace('step: load', 'step: validate-early'), /checkOrder/],
  ])('refuses a matrix with %s (fail fast at startup)', (_, text, message) => {
    expect(() => parseMatrix(text)).toThrow(MatrixError);
    expect(() => parseMatrix(text)).toThrow(message);
  });
});
