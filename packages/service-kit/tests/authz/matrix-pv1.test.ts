import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/testing/repo';
import { decide, requiredRoles } from '../../src/authz/engine';
import { loadMatrix } from '../../src/authz/matrix';

// "Po v1" decisions in the matrix and the contracts (ADR 0009 R85–R93, PV-1). The generated cell tests follow whatever
// the matrix says; these pin what the user decided (Q10 A, Q13 no, Q15 yes, filters only narrow, history only for the
// owner, heatmap never for students), so changing it is a visible, reviewed edit.
const matrix = loadMatrix(path.join(REPO_ROOT, 'docs/security/permissions.yaml'));
const raw = parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/security/permissions.yaml'), 'utf8')) as {
  questions: Record<string, unknown>;
  conditions: Record<string, { description: string }>;
  objects: Record<string, { actions: Record<string, { operations: string[]; contractGap?: string }> }>;
};

const alice = { sub: 'alice', roles: new Set(['student', 'teacher'] as const) };
const bart = { sub: 'bart', roles: new Set(['student'] as const) };
const admin = { sub: 'adam', roles: new Set(['admin'] as const) };
const carol = { sub: 'carol', roles: new Set(['student', 'admin'] as const) };

interface ContractOp {
  operationId?: string;
  summary?: string;
  description?: string;
  'x-mish-status'?: string;
  'x-mish-roles'?: string[];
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
const opById = (id: string) => contractOps().find(({ op }) => op.operationId === id)?.op;

/** Operations of Po v1 that PV-3 implements: served (no `planned`), still naming the item. */
const PV3_SERVED = [
  'listCourses',
  'createCourse',
  'getCourse',
  'updateCourse',
  'deleteCourse',
  'listCourseAccessGrants',
  'createCourseAccessGrant',
  'deleteCourseAccessGrant',
  'searchTeachers',
] as const;

/** Operations of Po v1 that PV-13 implements (the chapter's version history): served, still naming the item. */
const PV13_SERVED = ['listChapterVersions', 'getChapterVersion', 'restoreChapterVersion'] as const;

/** Operations of Po v1 that PV-9 implements (the selection heatmap): served, still naming the item. */
const PV9_SERVED = ['getModelSelectionHeatmap'] as const;

/** New operations of Po v1 and the item that implements each (planned until it lands). */
const PV_OPERATIONS: Readonly<Record<string, string>> = {};

describe('Po v1 matrix and contracts (ADR 0009)', () => {
  it('Q10 A (R86): a teacher sees every course, a draft of another teacher too; a student never sees a hidden one (404)', () => {
    expect(matrix.actions.get('course.read-others')?.cells.teacher).toMatchObject({ effect: 'allow', when: [] });
    const actions = matrix.operations.get('getCourse') ?? [];
    const foreignDraft = { conditions: { 'course-owner': false, published: false, 'course-visible': false } };
    expect(decide(matrix, actions, alice, foreignDraft).ok).toBe(true);
    const student = decide(matrix, actions, bart, foreignDraft);
    expect(student.ok).toBe(false);
    if (!student.ok) expect(student.error.code).toBe('NOT_FOUND');
    expect(Object.keys(raw.questions)).not.toContain('Q10');
  });

  it('Q15 yes (R86): a course owner manages co-owners, another teacher does not; teachers are found by searchTeachers', () => {
    expect(matrix.actions.get('course.manage-owners')?.cells.teacher).toMatchObject({
      effect: 'allow',
      when: ['course-owner'],
    });
    expect(decide(matrix, ['course.manage-owners'], alice, { conditions: { 'course-owner': true } }).ok).toBe(true);
    expect(decide(matrix, ['course.manage-owners'], alice, { conditions: { 'course-owner': false } }).ok).toBe(false);
    expect(Object.keys(raw.questions)).not.toContain('Q15');
    // The search is as narrow as searchStudents; listUsers (names with roles) stays admin-only.
    expect(requiredRoles(matrix, 'searchTeachers')).toEqual(['teacher', 'admin']);
    expect(requiredRoles(matrix, 'listUsers')).toEqual(['admin']);
    const search = opById('searchTeachers');
    expect(search?.['x-mish-roles']).toEqual(['teacher', 'admin']);
    // Only id, name and login (no e-mail, roles or lastSeen), and nothing can be added unnoticed.
    const users = parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/api/users.yaml'), 'utf8')) as {
      components: {
        schemas: { TeacherSummary: { properties: Record<string, unknown>; additionalProperties?: boolean } };
      };
    };
    const teacher = users.components.schemas.TeacherSummary;
    expect(Object.keys(teacher.properties).sort()).toEqual(['id', 'login', 'name']);
    expect(teacher.additionalProperties).toBe(false);
    // The last owner cannot be removed: the contract keeps ownerIds non-empty (400, CRS-024).
    const course = parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/api/course.yaml'), 'utf8')) as {
      components: { schemas: { CourseUpdate: { allOf: { properties?: { ownerIds?: { minItems?: number } } }[] } } };
    };
    expect(course.components.schemas.CourseUpdate.allOf[1]?.properties?.ownerIds?.minItems).toBe(1);
  });

  it('Q13 no (R86): granting a course is the owner’s action without a question; the module limits the fan-out', () => {
    const cells = matrix.actions.get('course.grant-access')?.cells;
    expect(cells?.teacher).toEqual({ effect: 'allow', when: ['course-owner'] });
    expect(cells?.admin).toEqual({ effect: 'allow', when: [] });
    expect(Object.keys(raw.questions)).not.toContain('Q13');
    // No undecided cell is left on courses (Q5 on audit.read is the only one in the matrix).
    const undecided = [...matrix.actions.values()].filter((a) =>
      Object.values(a.cells).some((c) => c?.effect === 'undecided'),
    );
    expect(undecided.map((a) => a.id)).toEqual(['audit.read']);
    const grant = opById('createCourseAccessGrant');
    expect(grant?.description).toMatch(/Q13 ne/);
    expect(grant?.description).toMatch(/vlastník kurzu/);
  });

  it('R87: a result filter by another teacher’s group is 404 (Q14 B), by her own group allowed, any group for the admin', () => {
    const actions = ['result.filter-group', 'result.filter-group-others'];
    const foreign = decide(matrix, actions, alice, {
      conditions: { 'group-owner': false, 'not-group-owner': true },
    });
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.error.code).toBe('NOT_FOUND');
    expect(decide(matrix, actions, alice, { conditions: { 'group-owner': true, 'not-group-owner': false } }).ok).toBe(
      true,
    );
    expect(decide(matrix, actions, carol, { conditions: { 'group-owner': false, 'not-group-owner': true } }).ok).toBe(
      true,
    );
    // A student has no filter cell at all (she sees only herself).
    for (const a of [...actions, 'result.filter-course'])
      expect(matrix.actions.get(a)?.cells.student, a).toBeUndefined();
  });

  it('R87 (narrowed 13. 12.): a result filter by course only for the course owner – a foreign course 403, the admin any', () => {
    // A foreign course would reveal whom it grants to and so who is in another teacher's groups (S3, Q14 B).
    expect(matrix.actions.get('result.filter-course')?.cells.teacher).toEqual(
      expect.objectContaining({ effect: 'allow', when: ['course-owner'] }),
    );
    const actions = ['result.filter-course'];
    expect(decide(matrix, actions, alice, { conditions: { 'course-owner': true } }).ok).toBe(true);
    const foreign = decide(matrix, actions, alice, { conditions: { 'course-owner': false } });
    expect(foreign.ok).toBe(false);
    // 403, not 404: the course itself is visible to every teacher (Q10 A), so the refusal reveals nothing.
    if (!foreign.ok) expect(foreign.error.code).toBe('NOT_PERMITTED');
    expect(decide(matrix, actions, carol, { conditions: { 'course-owner': false } }).ok).toBe(true);
  });

  it('R87 (PV-5): the filters stay off the operations – the guard ORs an operation’s actions, a filter must only narrow', () => {
    for (const a of ['filter-group', 'filter-group-others', 'filter-course']) {
      const def = raw.objects['result']?.actions[a];
      // Decided by the module (assessment ResultScope) after the results permission, not by the guard: on the
      // operation a group owner's allow would be ORed with result.read-others and widen it (ASM-067).
      expect(def?.operations, a).toEqual([]);
      expect(def?.contractGap, a).toBeUndefined();
    }
    expect(matrix.operations.get('listQuizResults')).toEqual(['result.read-own', 'result.read-others']);
    expect(matrix.operations.get('getQuizResultsOverview')).toEqual(['result.read-overview']);
    expect(matrix.operations.get('getQuizStudyImpact')).toEqual(['quiz.read-study-impact']);
    // The parameters are served now (no `planned`) on the results and the overview, and name the filter actions.
    for (const id of ['listQuizResults', 'getQuizResultsOverview']) {
      const params = (
        opById(id) as { parameters?: { name?: string; description?: string; 'x-mish-status'?: string }[] }
      ).parameters;
      for (const [name, action] of [
        ['groupId', 'result.filter-group'],
        ['courseId', 'result.filter-course'],
      ] as const) {
        const p = params?.find((x) => x.name === name);
        expect(p, `${id} ${name}`).toBeDefined();
        expect(p?.['x-mish-status'], `${id} ${name}`).toBeUndefined();
        expect(p?.description, `${id} ${name}`).toContain(action);
      }
    }
    // R87 amendment (PV-5, ADR 0008 R77): study impact has no group / course filter – a group the teacher composes
    // would difference one student's reading out of the comparison.
    const impact = (opById('getQuizStudyImpact') as { parameters?: { name?: string }[] }).parameters ?? [];
    expect(impact.map((p) => p.name)).not.toContain('groupId');
    expect(impact.map((p) => p.name)).not.toContain('courseId');
  });

  it('R92: chapter history only for the owner and the admin – another teacher 403 (not Q10 A), a student never', () => {
    expect(requiredRoles(matrix, 'listChapterVersions')).toEqual(['teacher', 'admin']);
    expect(requiredRoles(matrix, 'restoreChapterVersion')).toEqual(['teacher', 'admin']);
    for (const action of ['chapter.read-history', 'chapter.restore-version']) {
      expect(matrix.actions.get(action)?.cells.teacher, action).toMatchObject({ effect: 'allow', when: ['owner'] });
      expect(matrix.actions.get(action)?.cells.student, action).toBeUndefined();
      expect(decide(matrix, [action], alice, { ownerId: 'alice' }).ok, action).toBe(true);
      const foreign = decide(matrix, [action], alice, { ownerId: 'dana' });
      expect(foreign.ok, action).toBe(false);
      if (!foreign.ok) expect(foreign.error.code).toBe('NOT_PERMITTED');
      expect(decide(matrix, [action], carol, { ownerId: 'dana' }).ok, action).toBe(true);
    }
  });

  it('#347 (CH-044): an image a readable history holds is readable through image-chapter-access, nothing wider', () => {
    // The module evaluates the extension with the pending filter of getChapterVersion (chapter.read-history), so the
    // image follows exactly who may read the history: the owner, the admin and (ADR 0010 R106, #394) a co-author, never
    // another teacher or a student.
    expect(matrix.operations.get('getChapterVersion')).toEqual([
      'chapter.read-history',
      'chapter.read-history-collaborator',
    ]);
    expect(raw.conditions['image-chapter-access']?.description).toContain('chapter.read-history');
    expect(raw.objects['chapter']?.actions['read-image']?.operations).toEqual(['getChapterImage']);
    for (const role of ['student', 'teacher', 'admin'] as const) {
      expect(matrix.actions.get('chapter.read-image')?.cells[role], role).toMatchObject({
        effect: 'allow',
        when: ['image-chapter-access'],
      });
      expect(matrix.actions.get('chapter.read-image-hidden')?.cells[role], role).toMatchObject({
        effect: 'deny',
        when: ['not-image-chapter-access'],
        denyAs: 404,
      });
    }
    const actions = matrix.operations.get('getChapterImage') ?? [];
    const without = { conditions: { 'image-chapter-access': false, 'not-image-chapter-access': true } };
    for (const who of [alice, bart, admin]) {
      const denied = decide(matrix, actions, who, without);
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.error.code).toBe('NOT_FOUND');
    }
    const withAccess = { conditions: { 'image-chapter-access': true, 'not-image-chapter-access': false } };
    expect(decide(matrix, actions, admin, withAccess).ok).toBe(true);
  });

  it('R90: the selection heatmap only for the model owner and the admin; no student cell, another teacher 403', () => {
    expect(requiredRoles(matrix, 'getModelSelectionHeatmap')).toEqual(['teacher', 'admin']);
    const cells = matrix.actions.get('model.read-selection-heatmap')?.cells;
    expect(cells).toEqual({ teacher: { effect: 'allow', when: ['owner'] }, admin: { effect: 'allow', when: [] } });
    expect(decide(matrix, ['model.read-selection-heatmap'], alice, { ownerId: 'dana' }).ok).toBe(false);
    expect(decide(matrix, ['model.read-selection-heatmap'], bart, { ownerId: 'bart' }).ok).toBe(false);
  });

  it('R93: import into an existing chapter is an edit of it (owner / admin), only with a target; new chapters stay D2', () => {
    const def = raw.objects['chapter']?.actions['import-moodle-existing'];
    // PV-12 attached the operation: the gate lets teacher and admin through, the module decides on the real target.
    expect(def?.operations).toEqual(['importChapterFromMoodle']);
    expect(def?.contractGap).toBeUndefined();
    const cells = matrix.actions.get('chapter.import-moodle-existing')?.cells;
    expect(cells?.teacher).toMatchObject({ effect: 'allow', when: ['import-target', 'owner'] });
    expect(cells?.admin).toMatchObject({ effect: 'allow', when: ['import-target', 'not-owner'] });
    expect(matrix.actions.get('chapter.import-moodle')?.cells.admin?.effect).toBe('deny');
    expect(requiredRoles(matrix, 'importChapterFromMoodle')).toEqual(['teacher', 'admin']);
    const target = (ownerId: string) => ({ ownerId, conditions: { 'import-target': true } });
    expect(decide(matrix, ['chapter.import-moodle-existing'], alice, target('alice')).ok).toBe(true);
    expect(decide(matrix, ['chapter.import-moodle-existing'], alice, target('dana')).ok).toBe(false);
    expect(decide(matrix, ['chapter.import-moodle'], admin, undefined).ok).toBe(false);
  });

  it('#233 (PV-8): chapters with broken links are linked to listChapters, own chapters for a teacher, no student cell', () => {
    const def = raw.objects['chapter']?.actions['list-issues'];
    expect(def?.operations).toEqual(['listChapters']);
    expect(def?.contractGap).toBeUndefined();
    expect(matrix.operations.get('listChapters')).toContain('chapter.list-issues');
    expect(matrix.actions.get('chapter.list-issues')?.cells.teacher).toMatchObject({
      effect: 'allow',
      when: ['owner'],
    });
    expect(matrix.actions.get('chapter.list-issues')?.cells.student).toBeUndefined();
    // The list stays open to every signed-in role (no 403): the new action adds no role gate.
    expect(requiredRoles(matrix, 'listChapters')).toEqual([]);
  });

  it('every new operation is planned until its PV item lands, names the item and maps to an action of its own', () => {
    for (const [id, item] of Object.entries(PV_OPERATIONS)) {
      const op = opById(id);
      expect(op?.['x-mish-status'], id).toBe('planned');
      expect(`${op?.summary ?? ''} ${op?.description ?? ''}`, id).toContain(`implementuje ${item}`);
      expect(matrix.operations.get(id)?.length, id).toBeGreaterThan(0);
    }
    // PV-3 implemented the courses and searchTeachers, PV-13 the version history, PV-9 the heatmap: served, the summary still names
    // the item.
    for (const [ids, item] of [
      [PV3_SERVED, 'PV-3'],
      [PV13_SERVED, 'PV-13'],
      [PV9_SERVED, 'PV-9'],
    ] as const) {
      for (const id of ids) {
        const op = opById(id);
        expect(op?.['x-mish-status'], id).toBeUndefined();
        expect(`${op?.summary ?? ''} ${op?.description ?? ''}`, id).toContain(`implementuje ${item}`);
        expect(matrix.operations.get(id)?.length, id).toBeGreaterThan(0);
      }
    }
  });
});
