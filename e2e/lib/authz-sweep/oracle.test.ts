import { describe, expect, it } from 'vitest';
import { loadContracts, loadMatrix } from './contracts';
import { CONDITIONS, evaluate, type ChapterObject, type Identity, type OracleContext } from './oracle';

const matrix = loadMatrix();
const operations = new Map(loadContracts().map((o) => [o.operationId, o]));
const ctx: OracleContext = {
  matrix,
  operation: (id) => {
    const op = operations.get(id);
    if (!op) throw new Error(id);
    return op;
  },
};

const who = (name: Identity['name'], roles: Identity['roles'], groups: string[] = []): Identity => ({
  name,
  roles,
  sub: name === 'anonymous' ? null : `sub-${name}`,
  groups,
});
const anonymous = who('anonymous', []);
const bart = who('bart', ['student'], ['g1']);
const erik = who('erik', ['student']);
const alice = who('alice', ['student', 'teacher']);
const dana = who('dana', ['student', 'teacher']);
const carol = who('carol', ['student', 'admin']);

const chapter = (
  state: 'draft' | 'published',
  grants: ChapterObject['grants'],
  collaborators: ChapterObject['collaborators'] = [],
): ChapterObject => ({
  kind: 'chapter',
  cls: 'c',
  id: 'a'.repeat(24),
  owner: 'sub-alice',
  state,
  grants,
  versions: [],
  collaborators,
});
const status = (op: string, identity: Identity, object: Parameters<typeof evaluate>[3]) =>
  evaluate(ctx, ctx.operation(op), identity, object).status;

describe('the oracle of the authorization sweep', () => {
  it('knows every condition of permissions.yaml', () => {
    expect([...matrix.conditions].filter((c) => !(c in CONDITIONS))).toEqual([]);
  });

  it('walks checkOrder: 401, role 403, then the condition', () => {
    const published = chapter('published', [{ type: 'group', groupId: 'g1' }]);
    expect(status('getChapter', anonymous, published)).toBe(401);
    expect(status('getChapter', bart, published)).toBe('allow');
    expect(status('getChapter', erik, published)).toBe(404); // hidden: denyAs 404 (D7)
    expect(status('getChapter', alice, published)).toBe('allow');
    expect(status('getChapter', dana, published)).toBe('allow'); // read-others: every teacher (ADR 0005 R35)
    expect(status('getChapter', carol, published)).toBe('allow');
    expect(evaluate(ctx, ctx.operation('createChapter'), bart, null)).toMatchObject({
      status: 403,
      code: 'ROLE_REQUIRED',
    });
  });

  it('hides drafts from readers who are not the owner, nonexistent and malformed ids answer 404 / 400', () => {
    const draft = chapter('draft', [{ type: 'all' }]);
    expect(status('getChapter', bart, draft)).toBe(404);
    expect(status('getChapter', dana, draft)).toBe('allow');
    expect(status('getChapter', alice, draft)).toBe('allow');
    expect(status('getChapter', bart, { ...draft, missing: true })).toBe(404);
    expect(evaluate(ctx, ctx.operation('getChapter'), bart, { ...draft, malformed: true })).toMatchObject({
      status: 400,
      alt: 404,
    });
  });

  it('ADR 0010 R106 (#394): a co-author edits, reads the history and restores; share and other teachers do not', () => {
    const coAuthored = chapter('draft', [], [{ userId: 'sub-dana', right: 'edit' }]);
    const shared = chapter('draft', [], [{ userId: 'sub-dana', right: 'share' }]);
    for (const op of ['updateChapter', 'listChapterVersions', 'restoreChapterVersion', 'listChapterCollaborators']) {
      expect([op, status(op, dana, coAuthored)]).toEqual([op, 'allow']);
      expect([op, status(op, dana, shared)]).toEqual([op, 403]);
    }
    for (const op of ['publishChapter', 'deleteChapter', 'putChapterCollaborator', 'createChapterAccessGrant'])
      expect([op, status(op, dana, coAuthored)]).toEqual([op, 403]);
    expect(status('getChapterReach', dana, coAuthored)).toBe(403);
    expect(status('changeChapterOwner', dana, coAuthored)).toBe(403);
  });

  it('answers 404 for planned operations and the public status for public ones', () => {
    expect(status('listMyEnrollments', bart, null)).toBe(404);
    expect(status('getPublicSummary', anonymous, null)).toBe('public');
  });
});
