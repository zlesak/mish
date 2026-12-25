import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Principal, Role } from '../../src/auth/principal';
import { checkRole, decide, pendingFilterFor, requiredRoles } from '../../src/authz/engine';
import { loadMatrix, parseMatrix } from '../../src/authz/matrix';

const real = loadMatrix();
const sample = parseMatrix(fs.readFileSync(path.join(__dirname, '__fixtures__/sample-matrix.yaml'), 'utf8'));
const user = (sub: string, ...roles: Role[]): Principal => ({ sub, roles: new Set(roles) });
const alice = user('alice-sub', 'student', 'teacher');
const bart = user('bart-sub', 'student');
const carol = user('carol-sub', 'student', 'admin');
const dave = user('dave-sub', 'student', 'teacher');

describe('role gate (checkOrder "role", x-mish-roles)', () => {
  it('createChapter needs teacher; [] for operations every signed-in user may call', () => {
    expect(requiredRoles(real, 'createChapter')).toEqual(['teacher']);
    expect(requiredRoles(real, 'getChapter')).toEqual([]);
  });

  it('AUTH-012 / D2: admin without teacher cannot create a chapter → ROLE_REQUIRED with params.roles', () => {
    const r = checkRole(real, 'createChapter', carol);
    expect(r).toMatchObject({ ok: false, error: { code: 'ROLE_REQUIRED', params: { roles: ['teacher'] } } });
  });

  it('AUTH-008: a student gets ROLE_REQUIRED for a teacher action, a teacher passes', () => {
    expect(checkRole(real, 'updateChapter', bart).ok).toBe(false);
    expect(checkRole(real, 'updateChapter', alice).ok).toBe(true);
  });
});

describe('matrix cell (checkOrder "condition")', () => {
  const edit = real.operations.get('updateChapter')!.filter((a) => a.includes('edit'));

  it('AUTH-007 / D1: a teacher edits own chapter, not a foreign one; admin edits a foreign one', () => {
    expect(decide(real, edit, alice, { ownerId: 'alice-sub' }).ok).toBe(true);
    expect(decide(real, edit, alice, { ownerId: 'dave-sub' })).toMatchObject({
      ok: false,
      error: { code: 'NOT_PERMITTED' },
    });
    expect(decide(real, edit, carol, { ownerId: 'dave-sub' }).ok).toBe(true);
  });

  it('AUTH-009: content without an owner is foreign (admin only)', () => {
    expect(decide(real, edit, dave, { ownerId: null }).ok).toBe(false);
    expect(decide(real, edit, carol, { ownerId: null }).ok).toBe(true);
  });

  it('AUTH-024 / D7: a draft model is 404 for a student, readable for a teacher', () => {
    const read = real.operations.get('getModel')!;
    const draft = { conditions: { draft: true, published: false } };
    expect(decide(real, read, bart, draft)).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } });
    expect(decide(real, read, alice, draft).ok).toBe(true);
    expect(decide(real, read, bart, { conditions: { draft: false, published: true } }).ok).toBe(true);
  });

  it('the 404 response gives no reason (the reason is only for the audit record)', () => {
    const r = decide(real, real.operations.get('getModel')!, bart, { conditions: { draft: true } });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.detail).toBeUndefined();
      expect(r.error.reason).toMatch(/404/);
    }
  });

  it('an undecided cell denies until decided (README), naming the question in the reason', () => {
    const r = decide(sample, ['sample.review'], alice, {});
    expect(r).toMatchObject({ ok: false, error: { code: 'NOT_PERMITTED' } });
    if (!r.ok) expect(r.error.reason).toContain('Q1');
  });

  it('a condition the module did not supply is false (unknown means deny)', () => {
    expect(decide(sample, ['sample.read-published'], bart, {}).ok).toBe(false);
  });

  it('without a loader a conditional allow cell is deferred to the module (list filter), unconditional deny stays', () => {
    expect(decide(sample, ['sample.read-published', 'sample.read-draft'], bart, undefined)).toMatchObject({
      ok: true,
      value: { deferred: true },
    });
    expect(decide(sample, ['sample.create'], carol, undefined).ok).toBe(false);
  });
});

describe('pendingFilterFor (the list filter of a read without a route of its own)', () => {
  const pictures = (who: Principal) => pendingFilterFor(real, 'downloadModelPicture', who);

  it('gives a role only what its allow cells say: a student the published, a teacher everything', () => {
    expect(pictures(bart)).toEqual({
      unrestricted: false,
      anyOf: [{ action: 'model.read-published', role: 'student', when: ['published'] }],
    });
    expect(pictures(alice)).toEqual({ unrestricted: true, anyOf: [] });
  });

  it('a deny cell and the cell of a role the caller has not add nothing', () => {
    expect(pendingFilterFor(real, 'createChapter', bart)).toEqual({ unrestricted: false, anyOf: [] });
    expect(pictures(user('erin-sub'))).toEqual({ unrestricted: false, anyOf: [] });
  });

  it('refuses an operation the matrix does not know', () => {
    expect(() => pendingFilterFor(real, 'noSuchOperation', alice)).toThrow(/not in the permission matrix/);
  });
});
