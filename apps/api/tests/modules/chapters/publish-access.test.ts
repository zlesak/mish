import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Collection } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { loadMatrix, OUTBOX_COLLECTION, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { CoursesModule } from '../../../src/modules/courses';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsPublicApi, type PublishedModelRef } from '../../../src/modules/models';
import { UsersModule } from '../../../src/modules/users';
import {
  GROUP_GUARDS_COLLECTION,
  MAX_ACCESS_GRANTS,
  type ChapterDocument,
} from '../../../src/modules/chapters/chapter';
import { ChaptersService } from '../../../src/modules/chapters/chapters.service';
import { ChaptersModule } from '../../../src/modules/chapters/index';
import { ChapterTextSearch } from '../../../src/modules/chapters/ports';

// Publishing with a choice of who reads (#248, CRS-023 refining CRS-013) against the real `courses` module: the chosen
// grants are written by the same update that publishes (no moment where the chapter is published with the automatic
// "all signed-in" grant or with no chosen grant), a refused target leaves the chapter a draft, and the matrix of
// publishChapter is unchanged (the owner teacher and the admin; access-grant.manage has the same cells).

const matrix = loadMatrix();

@Global()
@Module({
  providers: [
    { provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } satisfies ChapterTextSearch },
  ],
  exports: [ChapterTextSearch],
})
class FakeTextSearchModule {}

const log = captureLogger();
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      FakeTextSearchModule,
      FlagsModule.forRoot(defaultFlagValues()),
      UsersModule,
      CoursesModule,
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue({
      getPublishedModels: async (ids: readonly string[]) =>
        ids.filter((id) => id === 'm-1').map((id): PublishedModelRef => ({ id, name: 'Lebka', version: 1 })),
      getAreas: async (id: string) => (id === 'm-1' ? {} : null),
      findModelIdsByName: async () => [],
      getPictureIds: async () => new Map(),
      getModelNames: async () => new Map(),
      getModelForQuiz: async () => null,
    } satisfies ModelsPublicApi)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  for (const c of ['courses_groups', 'courses_join_attempts', GROUP_GUARDS_COLLECTION, 'chapters', OUTBOX_COLLECTION])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
type Who = () => Promise<Record<string, string>>;
const bearer =
  (sub: string, roles: string[], claims: Record<string, unknown> = {}): Who =>
  async () => ({ Authorization: `Bearer ${await issuer.token({ sub, roles, claims })}` });
const alice = bearer('alice', ['teacher'], { name: 'Alice Nováková', preferred_username: 'alice' });
const dana = bearer('dana', ['teacher'], { name: 'Dana Učitelka', preferred_username: 'dana' });
const carol = bearer('carol', ['admin'], { name: 'Carol Správkyně', preferred_username: 'carol' });
const bart = bearer('bart', ['student'], { name: 'Bart Student', preferred_username: 'bart' });
const erik = bearer('erik', ['student'], { name: 'Erik Student', preferred_username: 'erik' });

const chapters = () => t.db.collection<ChapterDocument>('chapters');

async function signIn(...who: Who[]): Promise<void> {
  for (const w of who)
    expect(
      (
        await http()
          .get('/api/chapters')
          .set(await w())
      ).status,
    ).toBe(200);
}
const call = async (method: 'get' | 'post' | 'put' | 'delete', url: string, who: Who, body?: unknown) => {
  const server = http();
  const route = { get: server.get, post: server.post, put: server.put, delete: server.delete }[method].bind(server);
  const req = route(url).set(await who());
  return body === undefined ? req : req.send(body as object);
};
async function createGroup(name = '1. ročník', who: Who = alice): Promise<string> {
  const res = await call('post', '/api/groups', who, { name });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
async function addMembers(groupId: string, userIds: string[], who: Who = alice) {
  const res = await call('post', `/api/groups/${groupId}/members`, who, { userIds });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

/** A draft of alice (version 1) with no grants. */
async function draft(name = 'Lebka', who: Who = alice): Promise<string> {
  const created = await call('post', '/api/chapters', who, {
    name,
    description: null,
    content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
    mainModelId: 'm-1',
    subchapterModels: [],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id as string;
}
const publish = (id: string, body: Record<string, unknown>, who: Who = alice) =>
  call('post', `/api/chapters/${id}/publish`, who, { version: 1, ...body });
const stored = async (id: string) => (await chapters().findOne({ _id: id }))!;
const targetsOf = async (id: string) => (await stored(id)).accessGrants.map((g) => g.target);
const reads = async (id: string, who: Who) => (await call('get', `/api/chapters/${id}`, who)).status;
const listed = async (id: string, who: Who) =>
  ((await call('get', '/api/chapters?size=100', who)).body.elements as { id: string }[]).some((c) => c.id === id);
const selected = (targets: unknown[], extra: Record<string, unknown> = {}) => ({
  access: { audience: 'selected', targets, ...extra },
});

describe('CRS-023: publishing with a choice of who reads (#248)', () => {
  it('CRS-023: selected group G → published with only the grant to G: bart (∈ G) reads and lists it, erik does not; no "all signed-in" grant', async () => {
    await signIn(bart, erik);
    const groupId = await createGroup();
    await addMembers(groupId, ['bart']);
    const id = await draft();
    const res = await publish(id, selected([{ type: 'group', groupId }]));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.chapter.state).toBe('published');
    expect(await targetsOf(id)).toEqual([{ type: 'group', groupId }]);
    const [grant] = (await stored(id)).accessGrants;
    expect(grant).toMatchObject({ validFrom: null, validTo: null, origin: { type: 'direct' }, creatorId: 'alice' });
    // Audited like createChapterAccessGrant: one `create` of the access grant besides the `publish` of the chapter.
    expect(
      log
        .lines()
        .some(
          (l) =>
            l['event.dataset'] === 'mish.audit' && l['event.action'] === 'create' && l['mish.entity.id'] === grant!.id,
        ),
    ).toBe(true);
    expect([await reads(id, bart), await listed(id, bart)]).toEqual([200, true]);
    expect([await reads(id, erik), await listed(id, erik)]).toEqual([404, false]);
    // The group's guard document is written as for createChapterAccessGrant (CRS-020: a later GroupDeleted removes it).
    expect(await t.db.collection(GROUP_GUARDS_COLLECTION).findOne({ _id: groupId as never })).toMatchObject({
      deletedAtVersion: null,
    });
  });

  it('CRS-023: selected students and a group with from–to → one grant per target, each with the interval; duplicates written once', async () => {
    await signIn(bart, erik);
    const groupId = await createGroup();
    const id = await draft();
    const validFrom = '2026-01-01T00:00:00.000Z';
    const validTo = '2099-12-31T22:59:59.999Z';
    const res = await publish(
      id,
      selected(
        [
          { type: 'user', userId: 'erik' },
          { type: 'group', groupId },
          { type: 'user', userId: 'erik' },
        ],
        { validFrom, validTo },
      ),
    );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const grants = (await stored(id)).accessGrants;
    expect(grants.map((g) => g.target)).toEqual([
      { type: 'user', userId: 'erik' },
      { type: 'group', groupId },
    ]);
    for (const g of grants)
      expect([g.validFrom?.toISOString(), g.validTo?.toISOString()]).toEqual([validFrom, validTo]);
    expect([await reads(id, erik), await reads(id, bart)]).toEqual([200, 404]);
  });

  it('CRS-023: audience existing publishes with the grants the draft has and adds none', async () => {
    await signIn(bart, erik);
    const groupId = await createGroup();
    await addMembers(groupId, ['bart']);
    const id = await draft();
    const granted = await call('post', `/api/chapters/${id}/access-grants`, alice, {
      target: { type: 'group', groupId },
    });
    expect(granted.status).toBe(201);
    const res = await publish(id, { access: { audience: 'existing' } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.chapter.state).toBe('published');
    expect(await targetsOf(id)).toEqual([{ type: 'group', groupId }]);
    expect([await reads(id, bart), await reads(id, erik)]).toEqual([200, 404]);
  });

  it('CRS-013: without access publishing adds nothing: no "all signed-in", a group keeps the only access', async () => {
    await signIn(bart, erik);
    const groupId = await createGroup();
    await addMembers(groupId, ['bart']);
    const bare = await draft('A');
    const grouped = await draft('B');
    await call('post', `/api/chapters/${grouped}/access-grants`, alice, { target: { type: 'group', groupId } });
    expect((await publish(bare, {})).status).toBe(200);
    expect((await publish(grouped, {})).status).toBe(200);
    expect(await targetsOf(bare)).toEqual([]);
    expect(await targetsOf(grouped)).toEqual([{ type: 'group', groupId }]);
    expect([await reads(bare, bart), await reads(grouped, bart), await reads(grouped, erik)]).toEqual([404, 200, 404]);
  });

  it('CRS-023: "all signed-in" chosen beside one that is over really opens the chapter', async () => {
    await signIn(erik);
    const id = await draft();
    await call('post', `/api/chapters/${id}/access-grants`, alice, {
      target: { type: 'all-authenticated' },
      validTo: '2020-01-01T00:00:00.000Z',
    });
    expect((await publish(id, { access: { audience: 'all-authenticated' } })).status).toBe(200);
    expect((await stored(id)).accessGrants).toHaveLength(2);
    expect(await reads(id, erik)).toBe(200);
  });

  it('CRS-023: an unknown audience is refused and the chapter stays a draft', async () => {
    const id = await draft();
    const res = await publish(id, { access: { audience: 'everybody' } });
    expect([400, 422]).toContain(res.status);
    expect((await stored(id)).state).toBe('draft');
    expect(await targetsOf(id)).toEqual([]);
  });

  it('CRS-023: audience all-authenticated → (one "all signed-in" grant without interval)', async () => {
    const a = await draft('A');
    const b = await draft('B');
    expect((await publish(a, { access: { audience: 'all-authenticated' } })).status).toBe(200);
    expect((await publish(b, { access: { audience: 'all-authenticated' } })).status).toBe(200);
    for (const id of [a, b]) {
      const grants = (await stored(id)).accessGrants;
      expect(grants).toHaveLength(1);
      expect(grants[0]).toMatchObject({ target: { type: 'all-authenticated' }, validFrom: null, validTo: null });
    }
  });

  it('CRS-023: atomic – one conditional update publishes and writes the chosen grants; until it commits nobody reads, after it only G', async () => {
    await signIn(bart, erik);
    const groupId = await createGroup();
    await addMembers(groupId, ['bart']);
    const id = await draft();
    const service = app.get(ChaptersService);
    const real = Object.getOwnPropertyDescriptor(ChaptersService.prototype, 'collection')!.get!.call(
      service,
    ) as Collection<ChapterDocument>;
    const writes: { filter: unknown; update: Record<string, unknown> }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const afterWrite = new Promise<void>((resolve) => (written = resolve));
    const spy = vi.spyOn(service, 'collection', 'get').mockReturnValue(
      new Proxy(real, {
        get(target, prop, receiver) {
          if (!['findOneAndUpdate', 'updateOne', 'updateMany', 'replaceOne', 'bulkWrite'].includes(String(prop)))
            return Reflect.get(target, prop, receiver) as unknown;
          return async (...args: unknown[]) => {
            writes.push({ filter: args[0], update: args[1] as Record<string, unknown> });
            const result = await (Reflect.get(target, prop, receiver) as (...a: unknown[]) => Promise<unknown>).apply(
              target,
              args,
            );
            // Hold the transaction open after its write, before the commit.
            written();
            await gate;
            return result;
          };
        },
      }),
    );
    try {
      const publishing = publish(id, selected([{ type: 'group', groupId }])).then((r) => r);
      await afterWrite;
      // Inside the window: the write is not committed – the chapter is a draft for everybody but its owner.
      expect([await reads(id, bart), await reads(id, erik)]).toEqual([404, 404]);
      expect((await stored(id)).state).toBe('draft');
      release();
      expect((await publishing).status).toBe(200);
    } finally {
      release();
      spy.mockRestore();
    }
    expect(writes).toHaveLength(1);
    const [write] = writes;
    expect(write!.filter).toMatchObject({ _id: id, version: 1 });
    expect((write!.update['$set'] as Record<string, unknown>)['state']).toBe('published');
    const pushed = (write!.update['$push'] as { accessGrants: { $each: { target: unknown }[] } }).accessGrants.$each;
    expect(pushed.map((g) => g.target)).toEqual([{ type: 'group', groupId }]);
    expect([await reads(id, bart), await reads(id, erik)]).toEqual([200, 404]);
  });

  it('CRS-023: a group of another teacher or a missing one → 422 GROUP_NOT_FOUND at its pointer; the chapter stays a draft without grants', async () => {
    const foreign = await createGroup('Cizí', dana);
    const id = await draft();
    const res = await publish(
      id,
      selected([
        { type: 'user', userId: 'erik' },
        { type: 'group', groupId: foreign },
        { type: 'group', groupId: 'g-nikdy-nebyla' },
      ]),
    );
    expect([res.status, res.body.code, res.body.errors]).toEqual([
      422,
      'VALIDATION_FAILED',
      [
        { pointer: '/access/targets/1/groupId', code: 'GROUP_NOT_FOUND' },
        { pointer: '/access/targets/2/groupId', code: 'GROUP_NOT_FOUND' },
      ],
    ]);
    const after = await stored(id);
    expect([after.state, after.version, after.accessGrants]).toEqual(['draft', 1, []]);
  });

  it('CRS-023: a group deleted meanwhile (its tombstone is there) → 422 GROUP_NOT_FOUND, nothing published (CRS-020)', async () => {
    const groupId = await createGroup();
    const id = await draft();
    await t.db
      .collection(GROUP_GUARDS_COLLECTION)
      .insertOne({ _id: groupId as never, deletedAtVersion: 2, expiresAt: new Date(Date.now() + 3600_000) });
    const res = await publish(id, selected([{ type: 'group', groupId }]));
    expect([res.status, res.body.errors]).toEqual([
      422,
      [{ pointer: '/access/targets/0/groupId', code: 'GROUP_NOT_FOUND' }],
    ]);
    const after = await stored(id);
    expect([after.state, after.version, after.accessGrants]).toEqual(['draft', 1, []]);
  });

  it('CRS-023: selected while the chapter already has a direct "all signed-in" grant → 409 ACCESS_ALL_EXISTS, nothing changes (no silent deletion)', async () => {
    const groupId = await createGroup();
    const id = await draft();
    expect(
      (await call('post', `/api/chapters/${id}/access-grants`, alice, { target: { type: 'all-authenticated' } }))
        .status,
    ).toBe(201);
    const res = await publish(id, selected([{ type: 'group', groupId }]));
    expect([res.status, res.body.code]).toEqual([409, 'ACCESS_ALL_EXISTS']);
    const after = await stored(id);
    expect([after.state, after.version, after.accessGrants.map((g) => g.target.type)]).toEqual([
      'draft',
      1,
      ['all-authenticated'],
    ]);
  });

  it('CRS-023: grants already on the draft stay; the chosen ones are added next to them', async () => {
    const groupId = await createGroup();
    const id = await draft();
    expect(
      (await call('post', `/api/chapters/${id}/access-grants`, alice, { target: { type: 'user', userId: 'bart' } }))
        .status,
    ).toBe(201);
    expect((await publish(id, selected([{ type: 'group', groupId }]))).status).toBe(200);
    expect(await targetsOf(id)).toEqual([
      { type: 'user', userId: 'bart' },
      { type: 'group', groupId },
    ]);
  });

  it('CRS-023: invalid choices → 400/422 before anything is written (no targets, > 50, missing or foreign ids, to ≤ from)', async () => {
    const id = await draft();
    const cases: [Record<string, unknown>, number, string?][] = [
      [selected([]), 400],
      [selected(Array.from({ length: 51 }, (_, i) => ({ type: 'user', userId: `u${i}` }))), 400],
      [selected([{ type: 'all-authenticated' }]), 400],
      [selected([{ type: 'group', groupId: 'g', userId: 'x' }]), 400],
      [{ access: { audience: 'all-authenticated', targets: [] } }, 400],
      [{ access: { audience: 'nobody' } }, 400],
      [selected([{ type: 'user' }]), 400],
      [selected([{ type: 'group' }]), 400],
      [
        selected([{ type: 'user', userId: 'erik' }], {
          validFrom: '2026-02-01T00:00:00Z',
          validTo: '2026-01-01T00:00:00Z',
        }),
        422,
        '/access/validTo',
      ],
    ];
    for (const [body, status, pointer] of cases) {
      const res = await publish(id, body);
      expect(res.status, JSON.stringify([body, res.body])).toBe(status);
      if (pointer) expect(res.body.errors.map((e: { pointer: string }) => e.pointer)).toEqual([pointer]);
    }
    const after = await stored(id);
    expect([after.state, after.version, after.accessGrants]).toEqual(['draft', 1, []]);
  });

  it('CRS-023: more grants than MAX_ACCESS_GRANTS together with those already there → 422 ACCESS_GRANT_LIMIT, still a draft', async () => {
    const id = await draft();
    const existing = Array.from({ length: MAX_ACCESS_GRANTS - 1 }, (_, i) => ({
      id: `x${i}`,
      target: { type: 'user', userId: `u${i}` },
      validFrom: null,
      validTo: null,
      origin: { type: 'direct' },
      creatorId: 'alice',
      created: new Date(),
    }));
    await chapters().updateOne({ _id: id }, { $set: { accessGrants: existing as never } });
    const res = await publish(
      id,
      selected([
        { type: 'user', userId: 'a' },
        { type: 'user', userId: 'b' },
      ]),
    );
    expect([res.status, res.body.errors?.[0]?.code]).toEqual([422, 'ACCESS_GRANT_LIMIT']);
    expect((await stored(id)).state).toBe('draft');
  });

  it('CRS-023: "selected" on an already published chapter is refused (409), never ignored: ACCESS_ALL_EXISTS with the "all" grant, ALREADY_PUBLISHED without it', async () => {
    const groupId = await createGroup();
    const foreign = await createGroup('Cizí', dana);
    const id = await draft();
    expect((await publish(id, { access: { audience: 'all-authenticated' } })).status).toBe(200);
    const again = (targets: unknown[]) =>
      call('post', `/api/chapters/${id}/publish`, alice, { version: 2, ...selected(targets) });
    const withAll = await again([{ type: 'group', groupId }]);
    expect([withAll.status, withAll.body.code]).toEqual([409, 'ACCESS_ALL_EXISTS']);
    // The answer does not depend on the targets (a foreign group is not validated for a choice that is refused anyway).
    expect((await again([{ type: 'group', groupId: foreign }])).body.code).toBe('ACCESS_ALL_EXISTS');
    expect((await targetsOf(id)).map((t) => t.type)).toEqual(['all-authenticated']);
    await chapters().updateOne({ _id: id }, { $set: { accessGrants: [] } });
    const without = await again([{ type: 'group', groupId }]);
    expect([without.status, without.body.code]).toEqual([409, 'ALREADY_PUBLISHED']);
    const after = await stored(id);
    expect([after.state, after.version, after.accessGrants]).toEqual(['published', 2, []]);
    // Republishing without a choice (or for all signed-in) stays the idempotent 200 of CRS-013.
    expect((await call('post', `/api/chapters/${id}/publish`, alice, { version: 2 })).status).toBe(200);
    expect(
      (
        await call('post', `/api/chapters/${id}/publish`, alice, {
          version: 2,
          access: { audience: 'all-authenticated' },
        })
      ).status,
    ).toBe(200);
  });
});

describe('CRS-023: matrix of publishChapter with a choice (cells unchanged: chapter.publish-own / publish-others)', () => {
  it.each([
    ['teacher, owner (alice)', 200, alice],
    ['teacher, not owner (dana)', 403, dana],
    ['admin (carol)', 200, carol],
    ['student (bart)', 403, bart],
  ] as const)('%s → %i', async (_name, status, who) => {
    await signIn(bart);
    const id = await draft();
    const res = await publish(id, selected([{ type: 'user', userId: 'bart' }]), who);
    expect(res.status, JSON.stringify(res.body)).toBe(status);
    const after = await stored(id);
    expect(after.state).toBe(status === 200 ? 'published' : 'draft');
    expect(after.accessGrants.map((g) => g.target)).toEqual(status === 200 ? [{ type: 'user', userId: 'bart' }] : []);
  });

  it('admin (carol) may choose any teacher’s group (CRS-019: an admin sees every group)', async () => {
    const groupId = await createGroup('Dany', dana);
    const id = await draft();
    expect((await publish(id, selected([{ type: 'group', groupId }]), carol)).status).toBe(200);
    expect(await targetsOf(id)).toEqual([{ type: 'group', groupId }]);
  });
});
