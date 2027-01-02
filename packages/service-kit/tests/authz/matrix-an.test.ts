import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/testing/repo';
import { decide, requiredRoles } from '../../src/authz/engine';
import { loadMatrix } from '../../src/authz/matrix';

// Phase 3 "Analytika učení" in the matrix and the contracts (ADR 0008 R74–R80, AN-1). The generated cell tests follow
// whatever the matrix says; these pin what the user decided (R77: teachers see aggregates of their own content only,
// students only themselves, export only the admin), so changing it is a visible, reviewed edit.
const matrix = loadMatrix(path.join(REPO_ROOT, 'docs/security/permissions.yaml'));
const contract = parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/api/analytics.yaml'), 'utf8')) as {
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, unknown> };
};

const alice = { sub: 'alice', roles: new Set(['student', 'teacher'] as const) };
const bart = { sub: 'bart', roles: new Set(['student'] as const) };
const carol = { sub: 'carol', roles: new Set(['student', 'admin'] as const) };

interface Op {
  operationId: string;
  description?: string;
  parameters?: unknown[];
  'x-mish-status'?: string;
  'x-mish-roles'?: string[];
  'x-mish-public'?: boolean;
}
// Analytics operations of phase 3; operations added by Po v1 (ADR 0009, description opening "**Po v1, implementuje
// PV-…") are pinned in matrix-pv1.test.ts. Phase 3 operations that Po v1 only extends keep their AN item.
const ops: Op[] = Object.values(contract.paths)
  .flatMap((item) =>
    Object.entries(item)
      .filter(([m]) => ['get', 'put', 'post', 'delete', 'patch'].includes(m))
      .map(([, op]) => op as Op),
  )
  .filter((op) => !/^\*\*Po v1, implementuje PV-\d+/.test(op.description ?? ''));

const AN_OPERATIONS = {
  ingestLearningEvents: ['learning-event.ingest'],
  getMyLearningSummary: ['analytics.read-own'],
  getMyLearningData: ['analytics.read-own'],
  updateMyLearningPreferences: ['analytics.preferences-own'],
  getChapterReach: ['chapter.read-reach'],
  getModelProblemAreas: ['model.read-problem-areas'],
  getQuizStudyImpact: ['quiz.read-study-impact'],
  startLearningExport: ['analytics.export'],
  downloadLearningExport: ['analytics.export-download'],
  getUseSummary: ['analytics.read-use-summary'],
} as const;

/** Operations whose item has landed (the route exists, `x-mish-status: planned` dropped with it). */
const IMPLEMENTED = new Set<string>([
  'ingestLearningEvents', // AN-7
  'getChapterReach', // AN-5
  'getModelProblemAreas',
  'getQuizStudyImpact',
  'getMyLearningSummary', // AN-6
  'startLearningExport', // AN-9
  'downloadLearningExport',
  'getMyLearningData', // AN-8
  'updateMyLearningPreferences',
  'getUseSummary', // AN-11 (#1061)
]);

describe('phase 3 matrix and contract (ADR 0008)', () => {
  it('every analytics operation is described ahead (planned until its item lands), names its AN item and maps to its actions', () => {
    expect(ops.map((o) => o.operationId).sort()).toEqual(Object.keys(AN_OPERATIONS).sort());
    for (const op of ops) {
      expect(op['x-mish-status'], op.operationId).toBe(IMPLEMENTED.has(op.operationId) ? undefined : 'planned');
      expect(/implementuje AN-\d+/.test(op.description ?? ''), op.operationId).toBe(true);
      expect(matrix.operations.get(op.operationId), op.operationId).toEqual(
        AN_OPERATIONS[op.operationId as keyof typeof AN_OPERATIONS],
      );
    }
  });

  it('fail closed: a new action covers only analytics operations (planned ones, or those whose item has landed)', () => {
    const planned = new Set(ops.map((o) => o.operationId));
    const anActions = new Set(Object.values(AN_OPERATIONS).flat());
    for (const id of anActions) {
      const action = matrix.actions.get(id);
      expect(action?.operations.length, id).toBeGreaterThan(0);
      for (const op of action?.operations ?? []) expect(planned.has(op), `${id} → ${op}`).toBe(true);
    }
    // T0 extends getQuizResultsOverview without a new cell (AN-025 = ASM-060).
    expect(matrix.operations.get('getQuizResultsOverview')).toEqual(['result.read-overview']);
    expect(requiredRoles(matrix, 'getQuizResultsOverview')).toEqual(['teacher', 'admin']);
  });

  it('R77: chapter reach only for the chapter owner and the admin; another teacher 403, a student never reaches it', () => {
    expect(requiredRoles(matrix, 'getChapterReach')).toEqual(['teacher', 'admin']);
    const cells = matrix.actions.get('chapter.read-reach')?.cells;
    expect(cells).toEqual({ teacher: { effect: 'allow', when: ['owner'] }, admin: { effect: 'allow', when: [] } });
    expect(decide(matrix, ['chapter.read-reach'], alice, { ownerId: 'alice' }).ok).toBe(true);
    const foreign = decide(matrix, ['chapter.read-reach'], alice, { ownerId: 'dana' });
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.error.code).toBe('NOT_PERMITTED');
    expect(decide(matrix, ['chapter.read-reach'], carol, { ownerId: 'dana' }).ok).toBe(true);
  });

  it('R77: problem areas only for the model owner, study impact only for the quiz owner (quiz-owner as R49)', () => {
    expect(requiredRoles(matrix, 'getModelProblemAreas')).toEqual(['teacher', 'admin']);
    expect(matrix.actions.get('model.read-problem-areas')?.cells.teacher).toEqual({ effect: 'allow', when: ['owner'] });
    expect(decide(matrix, ['model.read-problem-areas'], alice, { ownerId: 'dana' }).ok).toBe(false);
    expect(requiredRoles(matrix, 'getQuizStudyImpact')).toEqual(['teacher', 'admin']);
    expect(matrix.actions.get('quiz.read-study-impact')?.cells.teacher).toEqual({
      effect: 'allow',
      when: ['quiz-owner'],
    });
    const notOwner = { ownerId: 'alice', conditions: { 'quiz-owner': false } };
    expect(decide(matrix, ['quiz.read-study-impact'], alice, notOwner).ok).toBe(false);
    expect(decide(matrix, ['quiz.read-study-impact'], alice, { conditions: { 'quiz-owner': true } }).ok).toBe(true);
  });

  it('R76/R77: a student sees only herself – self cells, and no analytics operation takes a user id', () => {
    for (const action of ['analytics.read-own', 'analytics.preferences-own'] as const)
      for (const role of ['student', 'teacher', 'admin'] as const)
        expect(matrix.actions.get(action)?.cells[role], `${action}/${role}`).toEqual({
          effect: 'allow',
          when: ['self'],
        });
    for (const op of ['getMyLearningSummary', 'getMyLearningData', 'updateMyLearningPreferences'])
      expect(requiredRoles(matrix, op)).toEqual([]);
    const text = JSON.stringify(contract);
    expect(text).not.toMatch(/"(userId|sub|learnerKey|attemptId|resultId|email)"\s*:/);
    for (const op of ops) expect(op.parameters ?? [], op.operationId).not.toContainEqual({ name: 'userId' });
  });

  it('R78: learning events need a token (not public like RUM); any signed-in user may send, identity from the token', () => {
    expect(matrix.publicOperations.has('ingestLearningEvents')).toBe(false);
    expect(ops.find((o) => o.operationId === 'ingestLearningEvents')?.['x-mish-public']).toBeUndefined();
    expect(requiredRoles(matrix, 'ingestLearningEvents')).toEqual([]);
    for (const role of ['student', 'teacher', 'admin'] as const)
      expect(matrix.actions.get('learning-event.ingest')?.cells[role]?.when).toEqual([]);
  });

  it('R80: export only the admin; only the initiator downloads, another admin gets 403 (DEVCR-AN-1 M5)', () => {
    expect(requiredRoles(matrix, 'startLearningExport')).toEqual(['admin']);
    expect(requiredRoles(matrix, 'downloadLearningExport')).toEqual(['admin']);
    expect(Object.keys(matrix.actions.get('analytics.export')?.cells ?? {})).toEqual(['admin']);
    expect(matrix.actions.get('analytics.export-download')?.cells).toEqual({
      admin: { effect: 'allow', when: ['initiator'] },
    });
    // The actions the route will decide with (not a hard-coded list), so a hidden deny-404 action fails here too.
    const actions = matrix.operations.get('downloadLearningExport') ?? [];
    expect(decide(matrix, actions, carol, { initiatorId: 'carol' }).ok).toBe(true);
    // Another admin sees the operation through operation.read-others, so 404 would hide nothing: 403 as today.
    const other = decide(matrix, actions, carol, { initiatorId: 'admin-2' });
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.error.code).toBe('NOT_PERMITTED');
    // A student with a forged initiator still has no cell (the role gate stops him first).
    expect(decide(matrix, actions, bart, { initiatorId: 'bart' }).ok).toBe(false);
  });
});
