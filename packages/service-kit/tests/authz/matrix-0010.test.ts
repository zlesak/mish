import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../../src/testing/repo';
import { decide, requiredRoles } from '../../src/authz/engine';
import { loadMatrix } from '../../src/authz/matrix';

// ADR 0010 "Spolupráce na kapitolách", step 1 (#393): what the user decided, pinned so that changing it is a visible,
// reviewed edit. R103: only the chapter's owner and the admin manage its collaborators (a collaborator does not pass
// the right on, T-B9-10); R100/R101 stay rules of the modules, not cells (the course cells are over the course).
const matrix = loadMatrix(path.join(REPO_ROOT, 'docs/security/permissions.yaml'));
const raw = parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/security/permissions.yaml'), 'utf8')) as {
  questions: Record<string, { note?: string }>;
  conditions: Record<string, { description: string }>;
  objects: Record<string, { actions: Record<string, { note?: string }> }>;
};

const alice = { sub: 'alice', roles: new Set(['teacher'] as const) };
const bart = { sub: 'bart', roles: new Set(['student'] as const) };
const carol = { sub: 'carol', roles: new Set(['admin'] as const) };

interface ContractOp {
  operationId?: string;
  description?: string;
  'x-mish-status'?: string;
  'x-mish-roles'?: string[];
  'x-mish-permission'?: string[];
  requestBody?: unknown;
}
const chapterContract = parse(fs.readFileSync(path.join(REPO_ROOT, 'docs/api/chapter.yaml'), 'utf8')) as {
  paths: Record<string, Record<string, ContractOp>>;
  components: { schemas: Record<string, { enum?: string[]; properties?: Record<string, unknown> }> };
};
const opById = (id: string) =>
  Object.values(chapterContract.paths)
    .flatMap((item) => Object.values(item))
    .find((op) => typeof op === 'object' && op !== null && op.operationId === id);

const COLLABORATOR_OPS = ['listChapterCollaborators', 'putChapterCollaborator', 'deleteChapterCollaborator'];

describe('ADR 0010 step 1 (#393): the collaborators of a chapter', () => {
  it('R103: chapter.manage-collaborators is the owner’s (teacher when owner) and the admin’s; a student has no cell', () => {
    const cells = matrix.actions.get('chapter.manage-collaborators')?.cells;
    expect(cells?.teacher).toEqual({ effect: 'allow', when: ['owner'] });
    expect(cells?.admin).toEqual({ effect: 'allow', when: [] });
    expect(cells?.student).toBeUndefined();
    const owner = { ownerId: 'alice' };
    // A collaborator is not the owner: the matrix sees a foreign chapter (chapter-collaborator gives no cell here).
    const collaborator = { ownerId: 'dana', conditions: { 'chapter-collaborator': true } };
    expect(decide(matrix, ['chapter.manage-collaborators'], alice, owner).ok).toBe(true);
    expect(decide(matrix, ['chapter.manage-collaborators'], alice, collaborator).ok).toBe(false);
    expect(decide(matrix, ['chapter.manage-collaborators'], carol, collaborator).ok).toBe(true);
    expect(decide(matrix, ['chapter.manage-collaborators'], bart, { ownerId: 'bart' }).ok).toBe(false);
  });

  it('the three operations are served (not planned), gated to teacher and admin; only the owner’s action writes', () => {
    for (const id of COLLABORATOR_OPS) {
      const op = opById(id);
      expect(op, id).toBeDefined();
      expect(op?.['x-mish-status'], id).toBeUndefined();
      // O6 (#394): a co-author reads the list (chapter.read-collaborators), the writes stay the owner's.
      expect(op?.['x-mish-permission'], id).toEqual(
        id === 'listChapterCollaborators'
          ? ['chapter.manage-collaborators', 'chapter.read-collaborators']
          : ['chapter.manage-collaborators'],
      );
      expect([...requiredRoles(matrix, id)].sort(), id).toEqual(['admin', 'teacher']);
    }
  });

  it('the rights are `share` and `edit` (step 2, #394); myRight knows both', () => {
    expect(chapterContract.components.schemas['CollaboratorRight']?.enum).toEqual(['share', 'edit']);
    const quick = chapterContract.components.schemas['QuickChapter'] as unknown as {
      allOf: { properties?: { myRight?: { enum?: unknown[] } } }[];
    };
    const myRight = quick.allOf.flatMap((p) => (p.properties?.myRight ? [p.properties.myRight] : []))[0];
    expect(myRight?.enum).toEqual(['owner', 'share', 'edit', null]);
    // A collaborator sees no list of the others (T-B9-12): only the owner's and the admin's operation names them.
    expect(Object.keys(chapterContract.components.schemas['ChapterCollaborator']?.properties ?? {}).sort()).toEqual([
      'login',
      'name',
      'right',
      'userId',
    ]);
  });

  it('Q3 is decided for chapters (one owner + collaborators); the condition chapter-collaborator is declared', () => {
    expect(raw.questions['Q3']?.note).toMatch(/ADR 0010 R99/);
    expect(raw.conditions['chapter-collaborator']?.description).toMatch(/R99/);
  });

  it('R100/R101 are rules of the modules: the course cells stay over the course, the notes name them', () => {
    expect(matrix.actions.get('course.grant-access')?.cells.teacher).toEqual({
      effect: 'allow',
      when: ['course-owner'],
    });
    expect(matrix.actions.get('course.edit-own')?.cells.teacher).toEqual({ effect: 'allow', when: ['course-owner'] });
    expect(raw.objects['course']?.actions['grant-access']?.note).toMatch(/R100/);
    expect(raw.objects['course']?.actions['edit-own']?.note).toMatch(/CHAPTER_NOT_SHARED/);
  });
});

// ADR 0010 step 2 (#394, R106, O1–O6): what a co-author (right `edit`, condition chapter-editor) may do, pinned.
describe('ADR 0010 step 2 (#394): the co-author', () => {
  const dana = { sub: 'dana', roles: new Set(['teacher'] as const) };
  /** dana on alice's chapter: a co-author, a share collaborator, or nothing. */
  const facts = (right: 'edit' | 'share' | null) => ({
    ownerId: 'alice',
    conditions: {
      'chapter-editor': right === 'edit',
      'not-chapter-editor': right !== 'edit',
      'chapter-owner': false,
      'import-target': true,
      published: true,
      draft: false,
    },
  });
  const allowed = (operationId: string, right: 'edit' | 'share' | null) =>
    decide(matrix, matrix.operations.get(operationId) ?? [], dana, facts(right)).ok;

  it('R106, CH-046: content, import into the chapter, history, restore and the list of collaborators (O6)', () => {
    for (const op of [
      'updateChapter',
      'listChapterVersions',
      'getChapterVersion',
      'restoreChapterVersion',
      'listChapterCollaborators',
    ]) {
      expect([op, allowed(op, 'edit')]).toEqual([op, true]);
      // `share` is not a right to edit, and another teacher has none (D1).
      expect([op, allowed(op, 'share'), allowed(op, null)]).toEqual([op, false, false]);
    }
    // The import decides its target actions itself (PV-12): the co-author's is one of them.
    const target = ['chapter.import-moodle-existing', 'chapter.import-moodle-existing-collaborator'];
    expect(decide(matrix, target, dana, facts('edit')).ok).toBe(true);
    expect(decide(matrix, target, dana, facts('share')).ok).toBe(false);
  });

  it('O1, O2, O4, R106: no publish, delete, owner change, collaborator writes, direct grants or reach', () => {
    for (const op of [
      'publishChapter',
      'unpublishChapter',
      'deleteChapter',
      'changeChapterOwner',
      'putChapterCollaborator',
      'deleteChapterCollaborator',
      'listChapterAccessGrants',
      'createChapterAccessGrant',
      'deleteChapterAccessGrant',
      'getChapterReach',
    ]) {
      expect([op, allowed(op, 'edit')]).toEqual([op, false]);
    }
  });

  it('O2: quiz results stay with the quiz owner (R49): no cell names the chapter or its co-authors', () => {
    for (const [id, action] of matrix.actions) {
      if (!id.startsWith('result.') && !id.startsWith('quiz.')) continue;
      for (const cell of Object.values(action.cells))
        expect([id, cell?.when.some((w) => w.startsWith('chapter-editor'))]).toEqual([id, false]);
    }
  });

  it('the cells: one allow cell per new action, teacher when chapter-editor; edit-others denies the rest', () => {
    for (const id of [
      'chapter.edit-collaborator',
      'chapter.read-history-collaborator',
      'chapter.restore-version-collaborator',
      'chapter.read-collaborators',
    ]) {
      expect([id, matrix.actions.get(id)?.cells]).toEqual([
        id,
        { teacher: { effect: 'allow', when: ['chapter-editor'] } },
      ]);
    }
    expect(matrix.actions.get('chapter.import-moodle-existing-collaborator')?.cells).toEqual({
      teacher: { effect: 'allow', when: ['import-target', 'chapter-editor'] },
    });
    expect(matrix.actions.get('chapter.edit-others')?.cells.teacher).toEqual({
      effect: 'deny',
      when: ['not-owner', 'not-chapter-editor'],
    });
    expect(raw.conditions['chapter-editor']?.description).toMatch(/R106/);
  });

  it('O5: changeChapterOwner takes keepPreviousOwnerAs (only `edit`), still the admin’s alone', () => {
    const schema = chapterContract.components.schemas['ChapterOwnerChange'] as {
      properties?: Record<string, { enum?: string[] }>;
    };
    expect(schema.properties?.['keepPreviousOwnerAs']?.enum).toEqual(['edit']);
    expect([...requiredRoles(matrix, 'changeChapterOwner')]).toEqual(['admin']);
  });
});
