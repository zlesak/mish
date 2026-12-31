import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { Collection, MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import {
  MalformedEventError,
  KIT_MONGO,
  loadMatrix,
  OUTBOX_COLLECTION,
  ServiceKitModule,
  type OutboxDocument,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { CoursesModule, CoursesPublicApi } from '../../../src/modules/courses';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsPublicApi, type PublishedModelRef } from '../../../src/modules/models';
import { UsersModule } from '../../../src/modules/users';
import { GROUP_GUARDS_COLLECTION, type ChapterDocument } from '../../../src/modules/chapters/chapter';
import { ChaptersService } from '../../../src/modules/chapters/chapters.service';
import { GroupDeletedConsumer } from '../../../src/modules/chapters/group-deleted.consumer';
import { ChaptersModule } from '../../../src/modules/chapters/index';
import { ChapterTextSearch } from '../../../src/modules/chapters/ports';

// Chapter grants to groups against the real `courses` module (V11-7, ADR 0007 R60): the GroupDeleted consumer with its
// tombstone (CRS-020, docs/events.md), the write conflict between createChapterAccessGrant and the consumer on the
// group's guard document (DEVCR-V11-1 N9) and the measured cost of reading group membership in getChapter. Group
// access in detail, list, search and quizzes, and the groups themselves: courses/courses.test.ts.

const matrix = loadMatrix();

@Global()
@Module({
  providers: [
    { provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } satisfies ChapterTextSearch },
  ],
  exports: [ChapterTextSearch],
})
class FakeTextSearchModule {}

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
        logger: captureLogger().logger,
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

/** `courses_groups` belongs to `courses`; read untyped here (AR-03), only to arrange and check. */
const groups = () => t.db.collection<{ _id: string; memberIds: string[] }>('courses_groups');
const chapters = () => t.db.collection<ChapterDocument>('chapters');
const outbox = () => t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);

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
async function issueCode(groupId: string): Promise<string> {
  const validTo = new Date(Date.now() + 24 * 3600_000).toISOString();
  const res = await call('post', `/api/groups/${groupId}/join-code`, alice, { validTo });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.code as string;
}
const join = async (code: string, who: Who = erik) => call('post', '/api/groups/join', who, { code });

/** A published chapter of alice whose only grant is to `groupId` (the "all signed-in" one of publishing removed). */
async function chapterOnlyFor(groupId: string, name = 'Lebka'): Promise<string> {
  const created = await call('post', '/api/chapters', alice, {
    name,
    description: null,
    content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
    mainModelId: 'm-1',
    subchapterModels: [],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.id as string;
  expect((await call('post', `/api/chapters/${id}/publish`, alice, { version: 1 })).status).toBe(200);
  await chapters().updateOne({ _id: id }, { $set: { accessGrants: [] } });
  const grant = await call('post', `/api/chapters/${id}/access-grants`, alice, { target: { type: 'group', groupId } });
  expect(grant.status, JSON.stringify(grant.body)).toBe(201);
  return id;
}

// ---------------------------------------------------------------------------------------------------------- CRS-020

describe('CRS-020: deleting a group removes its chapter grants (GroupDeleted, idempotent, tombstone)', () => {
  const deliver = async (data: Record<string, unknown>, eventId = `ev-${Math.random()}`) => {
    const consumer = app.get(GroupDeletedConsumer);
    const session = app.get<MongoClient>(KIT_MONGO).startSession();
    try {
      await session.withTransaction(() =>
        consumer.handle(
          {
            eventId,
            type: 'GroupDeleted',
            version: 1,
            aggregate: { type: 'group', id: String(data['groupId']) },
            data,
          } as never,
          session,
        ),
      );
    } finally {
      await session.endSession();
    }
  };

  it('CRS-020: G deleted → bart (was in G) gets 404 at once; GroupDeleted {groupId, version} in the outbox; grant shows groupName null', async () => {
    await signIn(bart, erik);
    const groupId = await createGroup();
    await addMembers(groupId, ['bart']);
    const chapterId = await chapterOnlyFor(groupId);
    expect((await call('get', `/api/chapters/${chapterId}`, bart)).status).toBe(200);
    expect((await call('delete', `/api/groups/${groupId}`, alice)).status).toBe(204);
    expect(await groups().findOne({ _id: groupId })).toBeNull();
    expect((await call('get', `/api/chapters/${chapterId}`, bart)).status).toBe(404);
    const events = await outbox().find({ 'envelope.type': 'GroupDeleted' }).toArray();
    expect(events.map((e) => [e.envelope.aggregate, e.envelope.data])).toEqual([
      [
        { type: 'group', id: groupId },
        { groupId, version: 2 },
      ],
    ]);
    // Before the consumer ran: the panel shows the grant of a deleted group (AS-05), access for nobody.
    const before = await call('get', `/api/chapters/${chapterId}/access-grants`, alice);
    expect(before.body.map((g: { groupName?: string | null }) => g.groupName)).toEqual([null]);
    await deliver(events[0]!.envelope.data as Record<string, unknown>, events[0]!.envelope.eventId);
    expect((await call('get', `/api/chapters/${chapterId}/access-grants`, alice)).body).toEqual([]);
  });

  it('CRS-020: the consumer removes the group’s grants from every chapter, once (repeated and older delivery change nothing)', async () => {
    const groupId = await createGroup();
    const other = await createGroup('Jiná');
    const a = await chapterOnlyFor(groupId, 'A');
    const b = await chapterOnlyFor(groupId, 'B');
    await call('post', `/api/chapters/${b}/access-grants`, alice, { target: { type: 'group', groupId: other } });
    await call('post', `/api/chapters/${b}/access-grants`, alice, { target: { type: 'all-authenticated' } });
    const versions = async () => (await chapters().find().sort({ name: 1 }).toArray()).map((c) => c.version);
    const before = await versions();
    await deliver({ groupId, version: 3 });
    await deliver({ groupId, version: 3 });
    await deliver({ groupId, version: 2 });
    const grantsOf = async (id: string) =>
      (await chapters().findOne({ _id: id }))!.accessGrants.map((g) => g.target.groupId ?? g.target.type);
    expect(await grantsOf(a)).toEqual([]);
    expect(await grantsOf(b)).toEqual([other, 'all-authenticated']);
    expect(await versions()).toEqual(before); // grants are not content: versions unchanged
    expect(await t.db.collection(GROUP_GUARDS_COLLECTION).findOne({ _id: groupId as never })).toMatchObject({
      deletedAtVersion: 3,
    });
    // malformed events are refused (dead-lettered at once by the relay)
    await expect(deliver({ groupId: ' ', version: 1 })).rejects.toBeInstanceOf(MalformedEventError);
    await expect(deliver({ version: 1 })).rejects.toBeInstanceOf(MalformedEventError);
  });

  it('CRS-020: a grant to a group whose tombstone is there (deleted, consumer ran first) → 422 GROUP_NOT_FOUND, no grant', async () => {
    const groupId = await createGroup();
    const chapterId = await chapterOnlyFor(groupId);
    await deliver({ groupId, version: 2 }); // as if the group was deleted while courses still answered "exists"
    const res = await call('post', `/api/chapters/${chapterId}/access-grants`, alice, {
      target: { type: 'group', groupId },
    });
    expect([res.status, res.body.errors]).toEqual([422, [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }]]);
    expect((await chapters().findOne({ _id: chapterId }))!.accessGrants).toEqual([]);
  });

  it('DEVCR-V11-1 N9: createChapterAccessGrant ‖ the consumer write the same guard document – no grant to a deleted group survives', async () => {
    const groupId = await createGroup();
    const chapterId = await chapterOnlyFor(groupId);
    await chapters().updateOne({ _id: chapterId }, { $set: { accessGrants: [] } });
    // Hold the grant's transaction open right after its guard write (before it pushes the grant and commits).
    const service = app.get(ChaptersService);
    const real = Object.getOwnPropertyDescriptor(ChaptersService.prototype, 'collection')!.get!.call(
      service,
    ) as Collection<ChapterDocument>;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let reachedPush!: () => void;
    const pushing = new Promise<void>((resolve) => (reachedPush = resolve));
    const spy = vi.spyOn(service, 'collection', 'get').mockReturnValue(
      new Proxy(real, {
        get(target, prop, receiver) {
          if (prop !== 'updateOne') return Reflect.get(target, prop, receiver) as unknown;
          return async (...args: Parameters<Collection<ChapterDocument>['updateOne']>) => {
            if (args[2]?.session !== undefined) {
              reachedPush();
              await gate;
            }
            return target.updateOne(...args);
          };
        },
      }),
    );
    // Every attempt of the consumer's transaction calls removeGroupGrants once; a second call = it was retried.
    const attempts = vi.spyOn(service, 'removeGroupGrants');
    try {
      const granting = call('post', `/api/chapters/${chapterId}/access-grants`, alice, {
        target: { type: 'group', groupId },
      }).then((r) => r);
      await pushing;
      // The group is deleted meanwhile and its consumer runs: its first attempt conflicts on the guard document.
      const consuming = deliver({ groupId, version: 2 });
      // The proof of the conflict: the consumer cannot commit while the grant's transaction holds the guard document.
      await vi.waitFor(() => expect(attempts.mock.calls.length).toBeGreaterThanOrEqual(2), { timeout: ciMs(10_000) });
      release();
      const [res] = await Promise.all([granting, consuming]);
      // The grant committed first; the consumer's retry ran after it and removed it.
      expect(res.status).toBe(201);
    } finally {
      release();
      spy.mockRestore();
      attempts.mockRestore();
    }
    expect((await chapters().findOne({ _id: chapterId }))!.accessGrants).toEqual([]);
  });

  it('deleteGroup: the group, its members and its code go; another teacher’s group → 404; outbox event only on success', async () => {
    const groupId = await createGroup();
    const code = await issueCode(groupId);
    expect((await call('delete', `/api/groups/${groupId}`, dana)).status).toBe(404);
    expect(await outbox().countDocuments({ 'envelope.type': 'GroupDeleted' })).toBe(0);
    expect((await call('delete', `/api/groups/${groupId}`, carol)).status).toBe(204);
    expect((await join(code)).body.code).toBe('JOIN_CODE_INVALID');
    expect((await call('delete', `/api/groups/${groupId}`, carol)).status).toBe(404);
  });
});

// ------------------------------------------------------------------------------------------------ performance (R60)

describe('getChapter with group grants (DETAIL risk: +1 query per request) – p95 measured', () => {
  it('p95 of getChapter: a chapter without and with a group grant (bart in 50 groups)', async () => {
    await signIn(bart);
    // 50 groups with bart, written directly (the measurement is about reading membership, not creating groups).
    const groupIds = [await createGroup('G00')];
    const now = new Date();
    await t.db.collection('courses_groups').insertMany(
      Array.from({ length: 49 }, (_, i) => ({
        _id: `g-${String(i + 1).padStart(22, '0')}`,
        name: `G${i + 1}`,
        nameKey: `g${i + 1}`,
        description: null,
        source: 'manual',
        ownerId: 'alice',
        creatorId: 'alice',
        creatorName: null,
        created: now,
        updated: now,
        version: 1,
        memberIds: ['bart'],
        joinCode: null,
      })) as never[],
    );
    groupIds.push(...Array.from({ length: 49 }, (_, i) => `g-${String(i + 1).padStart(22, '0')}`));
    await groups().updateMany({}, { $set: { memberIds: ['bart'] } });
    const plain = await chapterOnlyFor(groupIds[0]!, 'Bez skupiny');
    await chapters().updateOne(
      { _id: plain },
      {
        $set: {
          accessGrants: [
            {
              id: 'g-all',
              target: { type: 'all-authenticated' },
              validFrom: null,
              validTo: null,
              origin: { type: 'direct' },
              creatorId: 'alice',
              created: new Date(),
            },
          ],
        },
      },
    );
    const grouped = await chapterOnlyFor(groupIds[49]!, 'Se skupinou');
    const headers = await bart();
    const once = async (id: string) => {
      const begin = performance.now();
      const res = await http().get(`/api/chapters/${id}`).set(headers);
      expect(res.status).toBe(200);
      return performance.now() - begin;
    };
    for (let i = 0; i < 10; i++) await once(i % 2 === 0 ? plain : grouped); // warm-up
    // Interleaved, so both series see the same machine noise (GC, the container), then sorted per series.
    const series: Record<'plain' | 'grouped', number[]> = { plain: [], grouped: [] };
    for (let i = 0; i < 100; i++) {
      series.plain.push(await once(plain));
      series.grouped.push(await once(grouped));
    }
    const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.ceil(xs.length * p) - 1]!;
    const api = app.get(CoursesPublicApi);
    const direct: number[] = [];
    for (let i = 0; i < 100; i++) {
      const begin = performance.now();
      await api.groupIdsOf('bart');
      direct.push(performance.now() - begin);
    }
    const withGroups = pct(series.grouped, 0.95);
    console.info(
      `getChapter p50/p95 (100 interleaved each): without group grant ${pct(series.plain, 0.5).toFixed(2)}/` +
        `${pct(series.plain, 0.95).toFixed(2)} ms, with group grant ${pct(series.grouped, 0.5).toFixed(2)}/` +
        `${withGroups.toFixed(2)} ms; groupIdsOf alone ${pct(direct, 0.5).toFixed(2)}/${pct(direct, 0.95).toFixed(2)} ms`,
    );
    // Recorded in the report; the bound only catches an order-of-magnitude regression (no timing race).
    expect(withGroups).toBeLessThan(ciMs(250));
  });
});
