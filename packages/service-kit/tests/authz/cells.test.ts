import { describe, expect, it } from 'vitest';
import { decide } from '../../src/authz/engine';
import { allActionCellCases, cellCases } from '../../src/authz/cases';
import { loadMatrix } from '../../src/authz/matrix';

// Generated tests (docs/security/README.md "Testy"): one or more cases per cell of the real matrix. A new cell gets its
// tests without anyone writing them; a decision that disagrees with its cell fails here.
const matrix = loadMatrix();
const cases = allActionCellCases(matrix, { complementary: [['published', 'draft']] });

describe('permission matrix, every cell (docs/security/permissions.yaml)', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_, c) => {
    const sub = `${c.role}-sub`;
    const r = decide(matrix, [c.action], { sub, roles: new Set([c.role]) }, c.resource(sub));
    if (c.expected.allowed) expect(r.ok).toBe(true);
    else {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe(c.expected.status === 404 ? 'NOT_FOUND' : 'NOT_PERMITTED');
    }
  });

  it('covers every cell of every action, and every role without a cell', () => {
    let expectedMin = 0;
    for (const action of matrix.actions.values()) {
      for (const role of ['student', 'teacher', 'admin'] as const) {
        const cell = action.cells[role];
        expectedMin += cell?.effect === 'allow' ? 1 + cell.when.length : 1;
        expect(cases.some((c) => c.action === action.id && c.role === role)).toBe(true);
      }
    }
    expect(cases.length).toBe(expectedMin);
  });

  it('the undecided cells (Q-questions) are among them and are denied', () => {
    const undecided = cases.filter((c) => c.effect === 'undecided');
    expect(undecided.length).toBe(
      [...matrix.actions.values()].flatMap((a) => Object.values(a.cells)).filter((c) => c?.effect === 'undecided')
        .length,
    );
    expect(undecided.every((c) => !c.expected.allowed)).toBe(true);
  });

  it('operation-level cases see all actions of an operation (getModel: draft is 404 for a student)', () => {
    const op = cellCases(matrix, 'getModel', { complementary: [['published', 'draft']] });
    const studentDraft = op.find((c) => c.action === 'model.read-draft' && c.role === 'student');
    expect(studentDraft?.expected).toEqual({ allowed: false, status: 404 });
    // A student is denied a draft through read-published too (its "unless published" case), also as 404.
    const unlessPublished = op.find((c) =>
      c.name.startsWith('PERM model.read-published/student: denied unless published'),
    );
    expect(unlessPublished?.expected).toEqual({ allowed: false, status: 404 });
  });
});

describe('write-step conditions (decision W7-B: cancellable, like not-in-use)', () => {
  const cancel = cellCases(matrix, 'cancelOperation', { writeStepConditions: ['cancellable'] });
  const byName = (part: string) => cancel.filter((c) => c.name.includes(part));

  it('a caller the guard lets through, missing only cancellable, expects 409 at the write step', () => {
    const initiator = byName('operation.cancel-own/student: denied unless cancellable');
    expect(initiator).toHaveLength(1);
    expect(initiator[0]?.expected).toEqual({ allowed: false, status: 409, writeStep: 'cancellable' });
    const admin = byName('operation.cancel-others/admin: denied unless cancellable');
    expect(admin[0]?.expected).toEqual({ allowed: false, status: 409, writeStep: 'cancellable' });
  });

  it('a caller the guard refuses keeps 403/404: a non-initiator student or teacher gets 404 (D7, W7)', () => {
    for (const role of ['student', 'teacher']) {
      const c = byName(`operation.cancel-own/${role}: denied unless initiator`)[0];
      expect(c?.expected).toEqual({ allowed: false, status: 404 });
      expect(byName(`operation.cancel-others/${role}: denied`)[0]?.expected).toEqual({ allowed: false, status: 404 });
    }
  });

  it('a read case is never sent to the write step: the allow cell must contain the missing condition (DEVCR m5)', () => {
    for (const op of ['getOperation', 'streamOperationEvents']) {
      const reads = cellCases(matrix, op, { writeStepConditions: ['cancellable'] });
      expect(reads.filter((c) => !c.expected.allowed && c.expected.status === 409)).toEqual([]);
      const adminReadOwn = reads.find((c) => c.name.includes('operation.read-own/admin: denied unless initiator'));
      expect(adminReadOwn?.expected).toEqual({ allowed: false, status: 403 });
    }
  });

  it('without the option the same case is the guard’s 403 (the option is what moves it to the write step)', () => {
    const plain = cellCases(matrix, 'cancelOperation').find((c) =>
      c.name.includes('operation.cancel-others/admin: denied unless cancellable'),
    );
    expect(plain?.expected).toEqual({ allowed: false, status: 403 });
  });
});
