import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../testing/repo';
import { checkConsistency, loadContractOperations } from './contracts';
import { loadMatrix } from './matrix';

const matrix = loadMatrix(path.join(REPO_ROOT, 'docs/security/permissions.yaml'));

function apiCopy(edit: (file: string, text: string) => string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mish-api-'));
  for (const f of fs.readdirSync(path.join(REPO_ROOT, 'docs/api'))) {
    const text = fs.readFileSync(path.join(REPO_ROOT, 'docs/api', f), 'utf8');
    fs.writeFileSync(path.join(dir, f), edit(f, text));
  }
  return dir;
}

describe('matrix vs. contracts (x-mish-roles, x-mish-permission)', () => {
  it('docs/api agrees with docs/security/permissions.yaml', () => {
    const report = checkConsistency(matrix, loadContractOperations(path.join(REPO_ROOT, 'docs/api')));
    expect(report.errors).toEqual([]);
    expect(report.operations).toBeGreaterThanOrEqual(55);
  });

  it('a changed x-mish-roles in a contract copy is reported', () => {
    // createChapter: x-mish-roles [teacher] → [teacher, admin] (would let admin past the role gate, against D2).
    const dir = apiCopy((f, t) =>
      f === 'chapter.yaml'
        ? t.replace(/(x-mish-roles: )\[teacher\](\s+x-mish-permission: \[chapter\.create\])/, '$1[teacher, admin]$2')
        : t,
    );
    const report = checkConsistency(matrix, loadContractOperations(dir));
    expect(report.errors).toEqual([
      expect.stringMatching(/^createChapter \(chapter\.yaml\): x-mish-roles \[teacher, admin\] != matrix \[teacher\]/),
    ]);
  });

  it('an operation pointing at a missing action, or missing its extensions, is reported', () => {
    const dir = apiCopy((f, t) => (f === 'chapter.yaml' ? t.replace('[chapter.create]', '[chapter.make]') : t));
    const errors = checkConsistency(matrix, loadContractOperations(dir)).errors.join('\n');
    expect(errors).toMatch(/createChapter .*unknown action chapter\.make/);
    expect(errors).toMatch(/chapter\.create: createChapter does not list it/);
  });
});
