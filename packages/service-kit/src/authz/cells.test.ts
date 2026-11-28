import { describe, expect, it } from 'vitest';
import { decide } from './engine';
import { allActionCellCases, cellCases } from './cases';
import { loadMatrix } from './matrix';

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
