import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/testing/repo';
import { decide, requiredRoles } from '../../src/authz/engine';
import { loadMatrix } from '../../src/authz/matrix';

// v1.1 decisions in the matrix and the contracts (ADR 0007 R55–R64, V11-1). The generated cell tests follow whatever
// the matrix says; these pin what the user decided, so changing it is a visible, reviewed edit.
const matrix = loadMatrix(path.join(REPO_ROOT, 'docs/security/permissions.yaml'));
const raw = parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/security/permissions.yaml'), 'utf8')) as {
  questions: Record<string, unknown>;
  objects: Record<string, { actions: Record<string, { operations: string[]; contractGap?: string }> }>;
};
const teacher = { sub: 'alice', roles: new Set(['student', 'teacher'] as const) };

interface ContractOp {
  operationId?: string;
  summary?: string;
  description?: string;
  'x-mish-status'?: string;
}
function contractOps(): { file: string; op: ContractOp }[] {
  const dir = path.join(REPO_ROOT, 'docs/api');
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .flatMap((file) => {
      const doc = parse(fs.readFileSync(path.join(dir, file), 'utf8')) as {
        paths?: Record<string, Record<string, unknown>>;
      };
      return Object.values(doc.paths ?? {}).flatMap((item) =>
        Object.entries(item)
          .filter(([m]) => ['get', 'put', 'post', 'delete', 'patch'].includes(m))
          .map(([, op]) => ({ file, op: op as ContractOp })),
      );
    });
}

describe('v1.1 matrix (ADR 0007)', () => {
  it('Q14 B (R61): a teacher never sees another teacher’s group – 404, not 403 – and Q14 is closed', () => {
    const foreign = decide(matrix, ['group.read-own', 'group.read-others'], teacher, {
      ownerId: 'dana',
      conditions: { 'group-owner': false, 'group-manual': true },
    });
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.error.code).toBe('NOT_FOUND');
    const own = decide(matrix, ['group.read-own', 'group.read-others'], teacher, {
      ownerId: 'alice',
      conditions: { 'group-owner': true, 'group-manual': true },
    });
    expect(own.ok).toBe(true);
    expect(matrix.actions.get('group.read-others')?.cells.teacher).toEqual({ effect: 'deny', when: [], denyAs: 404 });
    expect(Object.keys(raw.questions)).not.toContain('Q14');
  });

  it('R61: students are searched by a separate operation; listUsers (teachers with roles) stays admin-only', () => {
    expect(requiredRoles(matrix, 'searchStudents')).toEqual(['teacher', 'admin']);
    expect(requiredRoles(matrix, 'listUsers')).toEqual(['admin']);
    expect(matrix.operations.get('listUsers')).toEqual(['user.read-teachers']);
  });

  it('R62: any signed-in user may try a join code; the code itself is checked by the module, not the guard', () => {
    expect(requiredRoles(matrix, 'joinGroup')).toEqual([]);
    for (const role of ['student', 'teacher', 'admin'] as const)
      expect(matrix.actions.get('group.join-by-code')?.cells[role]).toEqual({ effect: 'allow', when: [] });
  });

  it('fail closed: every v1.1 action on an operation the app already served is now linked by its item (no gap left)', () => {
    for (const action of ['quiz.list-issues', 'model.read-previous-tree'] as const) {
      const [object, name] = action.split('.') as [string, string];
      const def = raw.objects[object]?.actions[name];
      expect(def?.operations?.length, action).toBeGreaterThan(0);
      expect(def?.contractGap, action).toBeUndefined();
    }
  });

  it('V11-10 (QZ-047, ASM-065): quiz.list-issues is linked to listQuizzes, attempt.list-own to listMyAttempts, no gap left', () => {
    const issues = raw.objects['quiz']?.actions['list-issues'];
    expect(issues?.operations).toEqual(['listQuizzes']);
    expect(issues?.contractGap).toBeUndefined();
    expect(matrix.operations.get('listQuizzes')).toContain('quiz.list-issues');
    expect(matrix.operations.get('listMyAttempts')).toEqual(['attempt.list-own']);
  });

  it('FILE-028 (V11-9): model.read-previous-tree is linked to downloadModelFile, allowed only with attempt-snapshot', () => {
    const def = raw.objects['model']?.actions['read-previous-tree'];
    expect(def?.operations).toEqual(['downloadModelFile']);
    expect(def?.contractGap).toBeUndefined();
    expect(matrix.operations.get('downloadModelFile')).toContain('model.read-previous-tree');
    for (const role of ['student', 'teacher', 'admin'] as const) {
      const cell = matrix.actions.get('model.read-previous-tree')?.cells[role];
      expect([cell?.effect, cell?.when]).toEqual(['allow', ['attempt-snapshot']]);
    }
    // The role gate does not change: every signed-in user may try a download.
    expect(requiredRoles(matrix, 'downloadModelFile')).toEqual([]);
  });

  it('every operation described ahead (x-mish-status: planned) names who implements it', () => {
    const planned = contractOps().filter(({ op }) => op['x-mish-status'] === 'planned');
    // Floor = the enrollments of course.yaml, planned after Po v1 (R85); the courses themselves are served since PV-3,
    // and every other item drops its own markers.
    expect(planned.length).toBeGreaterThanOrEqual(4);
    for (const { file, op } of planned) {
      const text = `${op.summary ?? ''} ${op.description ?? ''}`;
      expect(/V11-\d+|AN-\d+|PV-\d+|po v1\.1|po Po v1/.test(text), `${file} ${op.operationId}`).toBe(true);
    }
    // The enrollments of course.yaml stay planned after Po v1 (ADR 0009 R85); everything else planned is a v1.1 item, an
    // item of phase 3 (ADR 0008, matrix-an.test.ts pins those) or of Po v1 (ADR 0009, matrix-pv1.test.ts).
    const later = planned
      .filter(({ op }) => !/V11-\d+|AN-\d+|PV-\d+/.test(`${op.summary ?? ''} ${op.description ?? ''}`))
      .map(({ op }) => op.operationId);
    expect(later.every((id) => /Enrollment/.test(id ?? ''))).toBe(true);
  });
});
