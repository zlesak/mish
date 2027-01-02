import 'reflect-metadata';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase } from '@mish/service-kit/testing/mongo';
import { client, COLLECTIONS, expectShape, startHarness, type Harness, type Who } from './courses.fixture';

// Collaboration on chapters, step 2 (ADR 0010 R106, O1–O6, #394) in the app's composition of users, courses and
// chapters: what a co-author (right `edit`) may do next to the owner, a `share` collaborator, another teacher, the admin
// and a student (CH-046, CH-049, T-B7-15 cells), that `edit` includes `share` (CH-047), who saved each version (CH-048,
// O3) and the owner change that keeps the previous owner as a co-author (O5). The decision inside the write's
// transaction (a right taken away between the guard and the save): chapters/chapters.test.ts "T-B7-15", the import:
// chapters/import/import-target.test.ts; the generated matrix cells: chapters/chapters.test.ts.

let h: Harness;
let c: ReturnType<typeof client>;
const log = captureLogger();

beforeAll(async () => {
  h = await startHarness(inject('mongoUrl'), log.logger, { testDatabase, createTestIssuer, testConfig });
  c = client(h);
});
afterAll(async () => {
  await h.app.close();
  await h.t.close();
});
beforeEach(async () => {
  for (const name of COLLECTIONS) await h.t.db.collection(name).deleteMany({});
});

const alice: Who = () => c.personas.alice();
const dana: Who = () => c.personas.dana();
const carol: Who = () => c.personas.carol();
const bart: Who = () => c.personas.bart();
const eva: Who = () => c.bearer('eva', ['teacher'], { name: 'Eva Třetí', preferred_username: 'eva' })();
const filip: Who = () => c.bearer('filip', ['teacher'], { name: 'Filip Čtvrtý', preferred_username: 'filip' })();

const text = (t: string) => ({ blocks: [{ id: 'p1', type: 'paragraph', data: { text: t } }] });
const save = (chapterId: string, who: Who, version: number, name = 'Kapitola', body = 'Text.') =>
  c.call('put', `/api/chapters/${chapterId}`, who, {
    name,
    description: null,
    content: text(body),
    mainModelId: 'm-1',
    subchapterModels: [],
    version,
  });

/**
 * alice's draft at version 2 with version 1 in its history; dana is its co-author (`edit`), eva shares it (`share`),
 * filip has no right.
 */
async function coAuthored(): Promise<string> {
  await c.signIn(alice, dana, eva, filip);
  const id = await c.chapter(alice, 'Kapitola', 'draft');
  expect((await save(id, alice, 1)).status).toBe(200);
  await c.share(id, alice, 'dana', 'edit');
  await c.share(id, alice, 'eva', 'share');
  return id;
}

type Actor = 'owner' | 'editor' | 'share' | 'teacher' | 'admin' | 'student';
const ACTORS: Record<Actor, Who> = {
  owner: alice,
  editor: dana,
  share: eva,
  teacher: filip,
  admin: carol,
  student: bart,
};

/** One request of an action on the chapter (nothing is shared between cases: each gets its own chapter). */
const ACTIONS: Record<string, { call: (id: string, who: Who) => ReturnType<typeof c.call>; allowed: Actor[] }> = {
  // R35: every teacher and the admin read the chapter; the student does not see a draft (404, D7).
  getChapter: {
    call: (id, who) => c.call('get', `/api/chapters/${id}`, who),
    allowed: ['owner', 'editor', 'share', 'teacher', 'admin'],
  },
  // R106: the co-author edits like the owner (chapter.edit-collaborator).
  updateChapter: { call: (id, who) => save(id, who, 2, 'Nový název'), allowed: ['owner', 'editor', 'admin'] },
  // O1: publishing decides who reads – the owner and the admin only.
  publishChapter: {
    call: (id, who) => c.call('post', `/api/chapters/${id}/publish`, who, { version: 2 }),
    allowed: ['owner', 'admin'],
  },
  unpublishChapter: {
    call: (id, who) => c.call('post', `/api/chapters/${id}/unpublish`, who, { version: 2 }),
    allowed: ['owner', 'admin'],
  },
  deleteChapter: {
    call: (id, who) => c.call('delete', `/api/chapters/${id}?version=2`, who),
    allowed: ['owner', 'admin'],
  },
  changeChapterOwner: {
    call: (id, who) => c.call('put', `/api/chapters/${id}/owner`, who, { ownerId: 'filip', version: 2 }),
    allowed: ['admin'],
  },
  // O4: the direct grants stay the owner's and the admin's.
  listChapterAccessGrants: {
    call: (id, who) => c.call('get', `/api/chapters/${id}/access-grants`, who),
    allowed: ['owner', 'admin'],
  },
  createChapterAccessGrant: {
    call: (id, who) =>
      c.call('post', `/api/chapters/${id}/access-grants`, who, { target: { type: 'user', userId: 'bart' } }),
    allowed: ['owner', 'admin'],
  },
  // R106, O5: the history and its restore.
  listChapterVersions: {
    call: (id, who) => c.call('get', `/api/chapters/${id}/versions`, who),
    allowed: ['owner', 'editor', 'admin'],
  },
  getChapterVersion: {
    call: (id, who) => c.call('get', `/api/chapters/${id}/versions/1`, who),
    allowed: ['owner', 'editor', 'admin'],
  },
  restoreChapterVersion: {
    call: (id, who) => c.call('post', `/api/chapters/${id}/versions/1/restore?version=2`, who),
    allowed: ['owner', 'editor', 'admin'],
  },
  setChapterVersionLabel: {
    call: (id, who) => c.call('put', `/api/chapters/${id}/versions/1/label`, who, { label: 'Před zkouškou' }),
    allowed: ['owner', 'editor', 'admin'],
  },
  // O6: the co-author reads the list, only the owner and the admin change it (R103).
  listChapterCollaborators: {
    call: (id, who) => c.call('get', `/api/chapters/${id}/collaborators`, who),
    allowed: ['owner', 'editor', 'admin'],
  },
  putChapterCollaborator: {
    call: (id, who) => c.call('put', `/api/chapters/${id}/collaborators/filip`, who, { right: 'edit' }),
    allowed: ['owner', 'admin'],
  },
  deleteChapterCollaborator: {
    call: (id, who) => c.call('delete', `/api/chapters/${id}/collaborators/eva`, who),
    allowed: ['owner', 'admin'],
  },
};

const CASES = Object.entries(ACTIONS).flatMap(([operation, action]) =>
  (Object.keys(ACTORS) as Actor[]).map((actor) => [operation, actor, action.allowed.includes(actor)] as const),
);

describe('CH-046, CH-049, T-B7-15: every action × owner, co-author, share, another teacher, admin, student', () => {
  it.each(CASES)('%s by %s → allowed %s', async (operation, actor, allowed) => {
    const id = await coAuthored();
    const before = await h.t.db.collection('chapters').findOne({ _id: id as never });
    const res = await ACTIONS[operation]!.call(id, ACTORS[actor]);
    if (allowed) {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    if (actor === 'student') {
      // A draft is not found for a student (D7); the teachers' operations are ROLE_REQUIRED.
      expect([res.status, res.body.code]).toEqual(
        operation === 'getChapter' ? [404, 'NOT_FOUND'] : [403, 'ROLE_REQUIRED'],
      );
    } else {
      // changeChapterOwner is the admin's alone: a teacher meets the role gate (R32).
      expect([res.status, res.body.code]).toEqual([
        403,
        operation === 'changeChapterOwner' ? 'ROLE_REQUIRED' : 'NOT_PERMITTED',
      ]);
    }
    // A refused call changes nothing (AUTH-011).
    expect(await h.t.db.collection('chapters').findOne({ _id: id as never })).toEqual(before);
  });

  it('a co-author edits a PUBLISHED chapter too (O1: the change is live at once, the chapter stays published)', async () => {
    await c.signIn(alice, dana, bart);
    const id = await c.chapter(alice, 'Kapitola', 'all');
    await c.share(id, alice, 'dana', 'edit');
    const res = await save(id, dana, 2, 'Kapitola', 'Opraveno Danou.');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ state: 'published', ownerId: 'alice', creatorId: 'alice', version: 3 });
    const student = await c.call('get', `/api/chapters/${id}`, bart);
    expect(student.body.content).toEqual(text('Opraveno Danou.'));
    // dana still cannot take it back from the readers (O1).
    expect((await c.call('post', `/api/chapters/${id}/unpublish`, dana, { version: 3 })).status).toBe(403);
  });

  it('the right taken away → the next save is 403 (CH-046); edit lowered to share → 403 as well', async () => {
    const id = await coAuthored();
    await c.share(id, alice, 'dana', 'share');
    expect((await save(id, dana, 2)).status).toBe(403);
    await c.share(id, alice, 'dana', 'edit');
    expect((await save(id, dana, 2)).status).toBe(200);
    await c.unshare(id, alice, 'dana');
    const res = await save(id, dana, 3);
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect((await c.call('get', `/api/chapters/${id}/versions`, dana)).status).toBe(403);
  });
});

describe('O6: the co-author sees the collaborators read-only; a share collaborator still only her own right', () => {
  it('dana (edit) lists [dana edit, eva share]; eva (share) 403; myRight edit / share', async () => {
    const id = await coAuthored();
    const list = await c.call('get', `/api/chapters/${id}/collaborators`, dana);
    expect(list.status).toBe(200);
    expectShape('chapter.yaml#/components/schemas/ChapterCollaboratorList', list.body);
    expect(list.body.elements.map((e: { userId: string; right: string }) => [e.userId, e.right])).toEqual([
      ['dana', 'edit'],
      ['eva', 'share'],
    ]);
    expect((await c.call('get', `/api/chapters/${id}/collaborators`, eva)).status).toBe(403);
    expect((await c.call('get', `/api/chapters/${id}`, dana)).body.myRight).toBe('edit');
    expect((await c.call('get', `/api/chapters/${id}`, eva)).body.myRight).toBe('share');
  });
});

describe('CH-047: edit includes share – the co-author adds the chapter to her course and her grant reaches it', () => {
  it('dana (edit) puts alice’s chapter into her course; G ∋ bart reaches it; lowered to share still; removed → 404', async () => {
    await c.signIn(alice, dana, bart);
    const chA = await c.chapter(alice, 'A');
    await c.share(chA, alice, 'dana', 'edit');
    const course = await c.course(dana, 'K', [chA]);
    const g = await c.group(dana, ['bart']);
    const grant = await c.grant(course, dana, { type: 'group', groupId: g });
    await c.deliver();
    expect(await c.inherited(chA)).toEqual([grant]);
    expect(await c.reads(bart, chA)).toBe(200);
    // edit → share does not change the reach (R102 "snížení edit → share nemění dosah").
    await c.share(chA, alice, 'dana', 'share');
    expect(await c.inherited(chA)).toEqual([grant]);
    await c.unshare(chA, alice, 'dana');
    expect(await c.inherited(chA)).toEqual([]);
    expect(await c.reads(bart, chA)).toBe(404);
  });

  it('the picker lists it for the co-author with myRight edit (SRC-026)', async () => {
    await c.signIn(alice, dana);
    const chA = await c.chapter(alice, 'A', 'draft');
    await c.share(chA, alice, 'dana', 'edit');
    const res = await c.call('get', '/api/chapters?shareable=true', dana);
    expect(res.body.elements.map((e: { id: string; myRight: string }) => [e.id, e.myRight])).toEqual([[chA, 'edit']]);
  });
});

describe('CH-048, O3: every version records who saved it; the student never sees the co-authors', () => {
  it('alice creates, dana saves, alice saves → v2 saved by Dana, v1 by Alice (names); creatorId stays alice', async () => {
    await c.signIn(alice, dana, bart);
    const id = await c.chapter(alice, 'Kapitola', 'draft');
    await c.share(id, alice, 'dana', 'edit');
    expect((await save(id, dana, 1, 'Kapitola', 'Danina verze.')).status).toBe(200);
    expect((await save(id, alice, 2, 'Kapitola', 'Alicina verze.')).status).toBe(200);
    for (const who of [alice, dana, carol]) {
      const list = await c.call('get', `/api/chapters/${id}/versions`, who);
      expect(list.status).toBe(200);
      expectShape('chapter.yaml#/components/schemas/ChapterVersionPage', list.body);
      const one = await c.call('get', `/api/chapters/${id}/versions/2`, who);
      expectShape('chapter.yaml#/components/schemas/ChapterVersion', one.body);
      const named = await c.call('put', `/api/chapters/${id}/versions/2/label`, who, { label: 'Dobrá' });
      expectShape('chapter.yaml#/components/schemas/ChapterVersionSummary', named.body);
      expect(list.body.elements.map((v: { version: number; savedBy: unknown }) => [v.version, v.savedBy])).toEqual([
        [2, { id: 'dana', name: 'Dana Učitelka' }],
        [1, { id: 'alice', name: 'Alice Nováková' }],
      ]);
    }
    const one = await c.call('get', `/api/chapters/${id}/versions/2`, dana);
    expect([one.body.savedBy.name, one.body.content]).toEqual(['Dana Učitelka', text('Danina verze.')]);
    const chapter = await c.call('get', `/api/chapters/${id}`, alice);
    expect([chapter.body.creatorId, chapter.body.ownerId]).toEqual(['alice', 'alice']);
    // The student reads the published chapter: no collaborators, no right, no saver (T-B9-12).
    expect(
      (
        await c.call('post', `/api/chapters/${id}/publish`, alice, {
          version: 3,
          access: { audience: 'all-authenticated' },
        })
      ).status,
    ).toBe(200);
    const student = await c.call('get', `/api/chapters/${id}`, bart);
    expect(student.status).toBe(200);
    for (const field of ['myRight', 'collaborators', 'savedBy']) expect(student.body).not.toHaveProperty(field);
    expect(JSON.stringify(student.body)).not.toContain('dana');
    expect((await c.call('get', `/api/chapters/${id}/versions`, bart)).body.code).toBe('ROLE_REQUIRED');
  });
});

describe('O5: the owner change can keep the previous owner as a co-author; the history follows (T-PV1-R3)', () => {
  it('carol hands alice’s chapter to its co-author dana, keeping alice: dana leaves the list, alice edits, both read the history', async () => {
    const id = await coAuthored();
    const res = await c.call('put', `/api/chapters/${id}/owner`, carol, {
      ownerId: 'dana',
      version: 2,
      keepPreviousOwnerAs: 'edit',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.ownerId).toBe('dana');
    const list = await c.call('get', `/api/chapters/${id}/collaborators`, dana);
    expect(list.body.elements.map((e: { userId: string; right: string }) => [e.userId, e.right])).toEqual([
      ['alice', 'edit'],
      ['eva', 'share'],
    ]);
    expect((await c.call('get', `/api/chapters/${id}`, alice)).body.myRight).toBe('edit');
    expect((await c.call('get', `/api/chapters/${id}`, dana)).body.myRight).toBe('owner');
    for (const who of [alice, dana])
      expect((await c.call('get', `/api/chapters/${id}/versions`, who)).status).toBe(200);
    // alice now edits as a co-author, publishes no longer (O1).
    expect((await save(id, alice, 3)).status).toBe(200);
    expect((await c.call('post', `/api/chapters/${id}/publish`, alice, { version: 4 })).status).toBe(403);
  });

  it('without the option (the default) the previous owner gets nothing: 403 on save and history', async () => {
    const id = await coAuthored();
    const res = await c.call('put', `/api/chapters/${id}/owner`, carol, { ownerId: 'filip', version: 2 });
    expect(res.status).toBe(200);
    expect((await c.call('get', `/api/chapters/${id}`, alice)).body.myRight).toBeNull();
    expect((await save(id, alice, 3)).status).toBe(403);
    expect((await c.call('get', `/api/chapters/${id}/versions`, alice)).status).toBe(403);
    // The co-author dana keeps her right under the new owner (R105).
    expect((await save(id, dana, 3)).status).toBe(200);
  });
});
