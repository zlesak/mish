import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../testing/repo';
import { decide, requiredRoles } from './engine';
import { loadMatrix } from './matrix';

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

  it('the three operations are served (not planned), gated to teacher and admin, and name only this action', () => {
    for (const id of COLLABORATOR_OPS) {
      const op = opById(id);
      expect(op, id).toBeDefined();
      expect(op?.['x-mish-status'], id).toBeUndefined();
      expect(op?.['x-mish-permission'], id).toEqual(['chapter.manage-collaborators']);
      expect([...requiredRoles(matrix, id)].sort(), id).toEqual(['admin', 'teacher']);
    }
  });

  it('step 1 writes only `share`; myRight already knows `edit` (step 2 needs no contract break)', () => {
    expect(chapterContract.components.schemas['CollaboratorRight']?.enum).toEqual(['share']);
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
