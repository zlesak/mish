import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/testing/repo';
import { checkConsistency, loadContractOperations } from '../../src/authz/contracts';
import { loadMatrix } from '../../src/authz/matrix';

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

  describe('public operations (x-mish-public ↔ matrix public list, R23)', () => {
    it('the repository lists exactly these operations as public, and they need no roles', () => {
      const ops = loadContractOperations(path.join(REPO_ROOT, 'docs/api'));
      const listed = [
        'downloadPublicSampleImage',
        'downloadPublicSampleModelFile',
        'getPublicSample',
        'getPublicSampleStatus',
        'getWebFlags',
        'ingestRumEvents',
      ];
      expect(
        ops
          .filter((o) => o.public)
          .map((o) => o.operationId)
          .sort(),
      ).toEqual(listed);
      expect([...matrix.publicOperations].sort()).toEqual(listed);
    });

    it('an operation marked x-mish-public but missing from the public list is reported', () => {
      const dir = apiCopy((f, t) =>
        f === 'operations.yaml'
          ? t.replace(
              /x-mish-roles: \[\]\n(\s+)x-mish-permission: \[operation\.read-own, operation\.read-others\]/,
              'x-mish-public: true',
            )
          : t,
      );
      expect(checkConsistency(matrix, loadContractOperations(dir)).errors).toEqual(
        expect.arrayContaining([
          expect.stringMatching(
            /^listOperations \(operations\.yaml\): x-mish-public but not in the matrix public list/,
          ),
        ]),
      );
    });

    it('a listed public operation whose contract is not x-mish-public is reported', () => {
      const dir = apiCopy((f, t) =>
        f === 'rum.yaml'
          ? t.replace(
              '\n      x-mish-public: true',
              '\n      x-mish-roles: []\n      x-mish-permission: [chapter.create]',
            )
          : t,
      );
      expect(checkConsistency(matrix, loadContractOperations(dir)).errors).toEqual(
        expect.arrayContaining([
          expect.stringMatching(/^ingestRumEvents \(rum\.yaml\): in the matrix public list but not x-mish-public/),
        ]),
      );
    });

    it('a listed public operation missing from docs/api is reported', () => {
      const dir = apiCopy((f, t) =>
        f === 'flags.yaml' ? t.replace('operationId: getWebFlags', 'operationId: getFlagz') : t,
      );
      const errors = checkConsistency(matrix, loadContractOperations(dir)).errors.join('\n');
      expect(errors).toMatch(/public getWebFlags: operation is not in docs\/api/);
      expect(errors).toMatch(/getFlagz \(flags\.yaml\): x-mish-public but not in the matrix public list/);
    });

    it('a public operation whose method or path differs from the matrix public entry is reported', () => {
      const dir = apiCopy((f, t) =>
        f === 'flags.yaml' ? t.replace('  /flags:\n    get:', '  /flags:\n    post:') : t,
      );
      expect(checkConsistency(matrix, loadContractOperations(dir)).errors).toEqual([
        expect.stringMatching(
          /^getWebFlags \(flags\.yaml\): matrix public says GET \/flags, contract has POST \/flags/,
        ),
      ]);
      const moved = apiCopy((f, t) => (f === 'rum.yaml' ? t.replace('  /rum:\n', '  /rum/events:\n') : t));
      expect(checkConsistency(matrix, loadContractOperations(moved)).errors).toEqual([
        expect.stringMatching(
          /^ingestRumEvents \(rum\.yaml\): matrix public says POST \/rum, contract has POST \/rum\/events/,
        ),
      ]);
    });

    it('a public operation that also declares roles or permissions is reported', () => {
      const dir = apiCopy((f, t) =>
        f === 'rum.yaml'
          ? t.replace('\n      x-mish-public: true', '\n      x-mish-public: true\n      x-mish-roles: []')
          : t,
      );
      expect(checkConsistency(matrix, loadContractOperations(dir)).errors).toEqual([
        expect.stringMatching(/^ingestRumEvents \(rum\.yaml\): public operation must not have x-mish-roles/),
      ]);
    });
  });
});
