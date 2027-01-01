import 'reflect-metadata';
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { Request } from 'express';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  cellCases,
  loadMatrix,
  OUTBOX_COLLECTION,
  requiredRoles,
  ServiceKitModule,
  type CellCase,
} from '@mish/service-kit';
import {
  captureLogger,
  createTestIssuer,
  setCurrentOperation,
  testConfig,
  type TestIssuer,
} from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { ChaptersModule, ChapterTextSearch } from '../../../src/modules/chapters';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsPublicApi, type PublishedModelRef } from '../../../src/modules/models';
import { QuizzesModule } from '../../../src/modules/quizzes';
import { SearchModule } from '../../../src/modules/search';
import { UsersModule } from '../../../src/modules/users';
import { CoursesModule, CoursesPublicApi } from '../../../src/modules/courses/index';
import {
  GROUP_OWNERS_COLLECTION,
  GROUPS_COLLECTION,
  JOIN_ATTEMPTS_COLLECTION,
  MAX_GROUPS_PER_OWNER,
  MAX_MEMBERS,
  type GroupDocument,
} from '../../../src/modules/courses/group';
import { GroupLoader } from '../../../src/modules/courses/group.loader';
import {
  coursesOptionsSchema,
  DEV_GROUP_CODE_KEY,
  generateCode,
  normalizeCode,
} from '../../../src/modules/courses/join-code';
import { GroupsService } from '../../../src/modules/courses/groups.service';
import { COURSES_CLOCK } from '../../../src/modules/courses/join-limit';
import { EMPTY_AFTER_FOLDING, HITS, MISSES, SEARCHED_NAME } from '../../shared/name-queries';

// The `courses` module (V11-7, ADR 0007 R60–R62) in the app's composition on a Testcontainers Mongo replica set: groups
// (CRS-014, CRS-015, CRS-019), the join code and its limit (CRS-017, CRS-018) on a fake clock, chapter access through a
// group in the detail, the list, the search and a chapter's quiz (CRS-016), GroupDeleted (CRS-020) with the write
// conflict against createChapterAccessGrant (DEVCR-V11-1 N9), every matrix cell of group.* over HTTP, contract shapes.

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();
// The fake app clock starts at a whole hour a day *after* the real time (FIX-crs018): stores keyed by time in Mongo (the
// TTL index of courses_join_attempts) are swept by the server's real clock, which must never be ahead of the app's
// fake one, or a TTL pass in the middle of a test drops records the app still counts (the CI flake on PR #226).
const HOUR = 3_600_000;
const T0 = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR);
const clock = { now: T0 };
const at = (minutes: number, seconds = 0) => new Date(T0.getTime() + minutes * 60_000 + seconds * 1000);
const textHits = { ids: [] as string[] };

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const log = captureLogger();
let logMark = 0;
/** Log records written since this test started. */
const logLines = () =>
  log
    .raw()
    .slice(logMark)
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  // The real indexes (the unique code hash, the memberIds index, the TTLs) are part of what is tested.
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
      FlagsModule.forRoot(defaultFlagValues()),
      UsersModule,
      CoursesModule,
      ChaptersModule,
      QuizzesModule,
      SearchModule,
    ],
  })
    .overrideProvider(COURSES_CLOCK)
    .useValue(() => clock.now)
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
    // The content index (search's projection) is filled by a consumer; here it proposes what the test says, and the
    // access filter of `chapters` decides (that is what CRS-016 is about).
    .overrideProvider(ChapterTextSearch)
    .useValue({ matchChapterIds: async () => textHits.ids } satisfies ChapterTextSearch)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  clock.now = T0;
  textHits.ids = [];
  logMark = log.raw().length;
  for (const c of [
    GROUPS_COLLECTION,
    GROUP_OWNERS_COLLECTION,
    JOIN_ATTEMPTS_COLLECTION,
    'chapters',
    'quizzes_quizzes',
    OUTBOX_COLLECTION,
    'kit_idempotency',
  ])
    await t.db.collection(c).deleteMany({});
  // Known users (R32) are kept across tests: the users module records a caller at most once per 15 minutes.
});

// ----------------------------------------------------------------------------------------------------------- helpers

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

const groups = () => t.db.collection<GroupDocument>(GROUPS_COLLECTION);
/** The chapters' collection, untyped (its document type is internal to `chapters`, AR-03). */
interface ChapterRow {
  _id: string;
  accessGrants: { target: { type: string; groupId?: string } }[];
}
const chapters = () => t.db.collection<ChapterRow>('chapters');

/** Any authenticated request records the caller as a known user (R32), which CRS-015 needs. */
async function signIn(...who: Who[]): Promise<void> {
  for (const w of who) {
    const res = await http()
      .get('/api/chapters')
      .set(await w());
    expect(res.status).toBe(200);
  }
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
  return call('post', `/api/groups/${groupId}/members`, who, { userIds });
}
async function issueCode(groupId: string, validTo = at(60 * 24), validFrom: Date | null = null, who: Who = alice) {
  const res = await call('post', `/api/groups/${groupId}/join-code`, who, {
    validFrom: validFrom?.toISOString() ?? null,
    validTo: validTo.toISOString(),
  });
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
  const published = await call('post', `/api/chapters/${id}/publish`, alice, { version: 1 });
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  const grants = await call('get', `/api/chapters/${id}/access-grants`, alice);
  for (const g of grants.body as { id: string }[]) {
    expect((await call('delete', `/api/chapters/${id}/access-grants/${g.id}`, alice)).status).toBe(204);
  }
  const grant = await call('post', `/api/chapters/${id}/access-grants`, alice, {
    target: { type: 'group', groupId },
  });
  expect(grant.status, JSON.stringify(grant.body)).toBe(201);
  return id;
}

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'users.yaml', 'course.yaml', 'chapter.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}
const expectShape = (ref: string, body: unknown) => {
  const validate = ajv.getSchema(`https://mish.test/api/${ref}`);
  if (validate === undefined) throw new Error(`no schema ${ref}`);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
};

// ------------------------------------------------------------------------------------------------- CRS-014 / CRS-019

describe('CRS-014: a teacher creates manual groups and owns them', () => {
  it('CRS-014: alice creates „1. ročník“ → 201, Location, owner alice, manual, no members and no code', async () => {
    const res = await call('post', '/api/groups', alice, { name: '  1. ročník  ', description: 'Pondělí' });
    expect(res.status).toBe(201);
    expect(res.headers['location']).toBe(`/api/groups/${res.body.id}`);
    expect(res.body).toMatchObject({
      name: '1. ročník',
      description: 'Pondělí',
      source: 'manual',
      ownerId: 'alice',
      creatorId: 'alice',
      memberCount: 0,
      memberIds: [],
      members: [],
      joinCode: null,
      version: 1,
    });
    expectShape('course.yaml#/components/schemas/Group', res.body);
  });

  it('CRS-014: carol (admin without teacher, D2) and bart may not create a group (403 ROLE_REQUIRED)', async () => {
    for (const who of [carol, bart]) {
      const res = await call('post', '/api/groups', who, { name: 'X' });
      expect([res.status, res.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    }
    expect(await groups().countDocuments()).toBe(0);
  });

  it('CRS-015: name 1–200 characters (blank after trimming → 422 REQUIRED), description ≤ 2000, unknown keys ignored', async () => {
    const blank = await call('post', '/api/groups', alice, { name: '   ' });
    expect([blank.status, blank.body.errors]).toEqual([422, [{ pointer: '/name', code: 'REQUIRED' }]]);
    expect((await call('post', '/api/groups', alice, { name: 'x'.repeat(201) })).status).toBe(400);
    expect((await call('post', '/api/groups', alice, { name: 'x', description: 'd'.repeat(2001) })).status).toBe(400);
    expect((await call('post', '/api/groups', alice, {})).status).toBe(400);
    const max = await call('post', '/api/groups', alice, {
      name: 'x'.repeat(200),
      description: 'd'.repeat(2000),
      ownerId: 'dana',
      source: 'moodle',
      memberIds: ['bart'],
    });
    expect(max.status).toBe(201);
    expect(max.body).toMatchObject({ ownerId: 'alice', source: 'manual', memberIds: [] });
  });

  it('CRS-021: an owner has at most 200 groups (422 GROUP_LIMIT_REACHED, params.maxGroups); deleting one frees a place', async () => {
    const now = new Date();
    const filler = (owner: string, n: number): GroupDocument[] =>
      Array.from({ length: n }, (_, i) => ({
        _id: new ObjectId().toHexString(),
        name: `G ${i}`,
        nameKey: `g ${i}`,
        description: null,
        source: 'manual',
        ownerId: owner,
        creatorId: owner,
        creatorName: null,
        created: now,
        updated: now,
        version: 1,
        memberIds: [],
        joinCode: null,
      }));
    await groups().insertMany(filler('alice', MAX_GROUPS_PER_OWNER - 1));
    // dana's groups are not alice's.
    await groups().insertMany(filler('dana', 5));
    const last = await createGroup('Poslední');
    const over = await call('post', '/api/groups', alice, { name: 'Navíc' });
    expect([over.status, over.body.code, over.body.params]).toEqual([422, 'GROUP_LIMIT_REACHED', { maxGroups: 200 }]);
    expect(over.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(await groups().countDocuments({ ownerId: 'alice' })).toBe(MAX_GROUPS_PER_OWNER);
    expect(await groups().countDocuments({ name: 'Navíc' })).toBe(0);
    // dana is under her own bound.
    expect((await call('post', '/api/groups', dana, { name: 'Danina' })).status).toBe(201);
    expect((await call('delete', `/api/groups/${last}`, alice)).status).toBe(204);
    expect((await call('post', '/api/groups', alice, { name: 'Znovu' })).status).toBe(201);
  });

  it('CRS-021: 10 parallel creations at 195 groups create exactly 5, never more (no race past the bound)', async () => {
    const now = new Date();
    await groups().insertMany(
      Array.from({ length: MAX_GROUPS_PER_OWNER - 5 }, (_, i) => ({
        _id: new ObjectId().toHexString(),
        name: `G ${i}`,
        nameKey: `g ${i}`,
        description: null,
        source: 'manual' as const,
        ownerId: 'alice',
        creatorId: 'alice',
        creatorName: null,
        created: now,
        updated: now,
        version: 1,
        memberIds: [],
        joinCode: null,
      })),
    );
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => call('post', '/api/groups', alice, { name: `Souběh ${i}` })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 201, 422, 422, 422, 422, 422]);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.code === 'GROUP_LIMIT_REACHED')).toBe(true);
    expect(await groups().countDocuments({ ownerId: 'alice' })).toBe(MAX_GROUPS_PER_OWNER);
  });

  it('updateGroup: name and description over the expected version (409 VERSION_CONFLICT with currentVersion)', async () => {
    const id = await createGroup();
    const ok = await call('put', `/api/groups/${id}`, alice, { name: 'Nový název', description: null, version: 1 });
    expect([ok.status, ok.body.name, ok.body.version]).toEqual([200, 'Nový název', 2]);
    const stale = await call('put', `/api/groups/${id}`, alice, { name: 'Jiný', version: 1 });
    expect([stale.status, stale.body.code, stale.body.params]).toEqual([
      409,
      'VERSION_CONFLICT',
      { currentVersion: 2, savedBySelf: true },
    ]);
  });
});

describe('CRS-019: another teacher’s group does not exist for a teacher (Q14 B, IDOR on group ids); the admin sees all', () => {
  let danas: string;
  beforeEach(async () => {
    await signIn(bart);
    danas = await createGroup('Danina skupina', dana);
    await addMembers(danas, ['bart'], dana);
  });

  it('AUD-005: probing another teacher’s group is audited as denied (id only, never the name); a missing group is not', async () => {
    const audits = () =>
      logLines().filter((l) => l['event.dataset'] === 'mish.audit' && l['event.outcome'] === 'denied');
    expect((await call('get', `/api/groups/${danas}`, alice)).status).toBe(404);
    expect((await call('put', `/api/groups/${danas}`, alice, { name: 'X', version: 1 })).status).toBe(404);
    expect(
      audits().map((l) => [
        l['event.action'],
        l['user.id'],
        l['mish.entity.type'],
        l['mish.entity.id'],
        l['mish.reason'],
      ]),
    ).toEqual([
      ['getgroup', 'alice', 'group', danas, 'NOT_FOUND: foreign group (CRS-019)'],
      ['update', 'alice', 'group', danas, 'NOT_FOUND: foreign group (CRS-019)'],
    ]);
    expect(audits()[1]!['mish.permissions']).toEqual(['group.edit']);
    expect(JSON.stringify(audits())).not.toContain('Danina skupina');
    const mark = audits().length;
    expect((await call('get', '/api/groups/000000000000000000000000', alice)).status).toBe(404);
    expect(audits()).toHaveLength(mark);
  });

  it('AUD-005 (#234): the loader’s denied record names the route’s own @Operation, whatever the route path is', async () => {
    // GroupLoader keeps no copy of the controller's routes: a renamed route still audits its operation and actions.
    const loader = app.get(GroupLoader);
    const req = {
      params: { groupId: danas },
      method: 'POST',
      path: `/api/groups/${danas}/renamed`,
      route: { path: '/api/groups/:groupId/renamed' },
    } as unknown as Request;
    setCurrentOperation(req, {
      operationId: 'addGroupMembers',
      load: GroupLoader,
      audit: { action: 'members-added', entity: 'group' },
    });
    expect(await loader.load(req, { sub: 'alice', roles: new Set(['teacher']) })).toBeUndefined();
    const denied = logLines().filter((l) => l['event.dataset'] === 'mish.audit' && l['event.outcome'] === 'denied');
    expect(denied.map((l) => [l['event.action'], l['mish.entity.id'], l['mish.permissions']])).toEqual([
      ['members-added', danas, [...(matrix.operations.get('addGroupMembers') ?? [])]],
    ]);
    expect(matrix.operations.get('addGroupMembers')?.length).toBeGreaterThan(0);
    // An operation without its own audit verb is recorded under its operationId (as the guard does).
    setCurrentOperation(req, { operationId: 'getGroup', load: GroupLoader });
    await loader.load(req, { sub: 'alice', roles: new Set(['teacher']) });
    expect(
      logLines()
        .filter((l) => l['event.outcome'] === 'denied')
        .at(-1)?.['event.action'],
    ).toBe('getgroup');
  });

  it('CRS-019: a chapter’s grant list names another’s group and its owner; the group itself stays unknown', async () => {
    const own = await createGroup('Alicina');
    const chapter = await chapterOnlyFor(own);
    const foreign = await call('post', `/api/chapters/${chapter}/access-grants`, carol, {
      target: { type: 'group', groupId: danas },
    });
    expect(foreign.status, JSON.stringify(foreign.body)).toBe(201);
    const names = async (who: Who) =>
      (
        (await call('get', `/api/chapters/${chapter}/access-grants`, who)).body as {
          target: { groupId: string };
          groupName: string | null;
        }[]
      ).map((g) => [g.target.groupId, g.groupName]);
    for (const who of [alice, carol])
      expect(await names(who)).toEqual([
        [own, 'Alicina'],
        [danas, 'Danina skupina'],
      ]);
    expect((await call('get', `/api/groups/${danas}`, alice)).status).toBe(404);
  });

  it('CRS-019: alice gets 404 on detail, update, delete, members, removal and code of dana’s group; nothing changes', async () => {
    const before = await groups().findOne({ _id: danas });
    const base = `/api/groups/${danas}`;
    for (const [method, url, body] of [
      ['get', base, undefined],
      ['put', base, { name: 'Ukradená', version: 1 }],
      ['delete', base, undefined],
      ['post', `${base}/members`, { userIds: ['alice'] }],
      ['delete', `${base}/members/bart`, undefined],
      ['post', `${base}/join-code`, { validTo: at(60).toISOString() }],
      ['delete', `${base}/join-code`, undefined],
    ] as const) {
      const res = await call(method, url, alice, body);
      expect([method, url, res.status, res.body.code]).toEqual([method, url, 404, 'NOT_FOUND']);
    }
    expect(await groups().findOne({ _id: danas })).toEqual(before);
    // The answer for a foreign group is the answer for a group that does not exist.
    const missing = await call('get', '/api/groups/000000000000000000000000', alice);
    expect([missing.status, missing.body.code]).toEqual([404, 'NOT_FOUND']);
  });

  it('CRS-019: listGroups of alice leaves dana’s group out of elements and total; carol (admin) lists both', async () => {
    const own = await createGroup('Alicina');
    const list = await call('get', '/api/groups', alice);
    expect(list.status).toBe(200);
    expect([list.body.total, list.body.elements.map((g: { id: string }) => g.id)]).toEqual([1, [own]]);
    expectShape('course.yaml#/components/schemas/GroupPage', list.body);
    // A list row carries memberCount, never the members or the code.
    expect(list.body.elements[0]).not.toHaveProperty('memberIds');
    expect(list.body.elements[0]).not.toHaveProperty('members');
    expect(list.body.elements[0]).not.toHaveProperty('joinCode');
    const all = await call('get', '/api/groups', carol);
    expect(all.body.total).toBe(2);
    expect(all.body.elements.map((g: { name: string; memberCount: number }) => [g.name, g.memberCount])).toEqual([
      ['Alicina', 0],
      ['Danina skupina', 1],
    ]);
    const named = await call('get', '/api/groups?name=DANINA', carol);
    expect(named.body.elements.map((g: { id: string }) => g.id)).toEqual([danas]);
  });

  it('#733: groups are found by name without diacritics, any case and spacing, literally', async () => {
    const found = await createGroup(SEARCHED_NAME);
    const list = async (name: string) =>
      (await call('get', `/api/groups?name=${encodeURIComponent(name)}`, alice)).body.elements.map(
        (g: { id: string }) => g.id,
      ) as string[];
    for (const q of HITS) expect(await list(q), q).toEqual([found]);
    for (const q of MISSES) expect(await list(q), q).toEqual([]);
    for (const q of EMPTY_AFTER_FOLDING) expect(await list(q), q).toEqual(await list(''));
  });

  it('CRS-019: carol (admin) reads and manages dana’s group; students get 403 ROLE_REQUIRED on every group route', async () => {
    const detail = await call('get', `/api/groups/${danas}`, carol);
    expect([detail.status, detail.body.ownerId]).toEqual([200, 'dana']);
    expect((await call('put', `/api/groups/${danas}`, carol, { name: 'Přejmenovaná', version: 1 })).status).toBe(200);
    for (const who of [bart, erik]) {
      for (const [method, url] of [
        ['get', '/api/groups'],
        ['get', `/api/groups/${danas}`],
        ['delete', `/api/groups/${danas}/members/bart`],
      ] as const) {
        const res = await call(method, url, who);
        expect([url, res.status, res.body.code]).toEqual([url, 403, 'ROLE_REQUIRED']);
      }
    }
  });

  it('CRS-019: createChapterAccessGrant to dana’s group by alice → 422 GROUP_NOT_FOUND, like a missing group', async () => {
    const own = await createGroup();
    const chapter = await chapterOnlyFor(own);
    for (const groupId of [danas, '000000000000000000000000']) {
      const res = await call('post', `/api/chapters/${chapter}/access-grants`, alice, {
        target: { type: 'group', groupId },
      });
      expect([res.status, res.body.errors]).toEqual([422, [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }]]);
    }
    const noId = await call('post', `/api/chapters/${chapter}/access-grants`, alice, { target: { type: 'group' } });
    expect(noId.body.errors).toEqual([{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }]);
    expect((await chapters().findOne({ _id: chapter }))!.accessGrants).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------------------- CRS-015

describe('CRS-015: members are known users only, at most 2000', () => {
  it('CRS-015: addGroupMembers [bart, nikdo] → 422 USER_UNKNOWN at /userIds/1 and nothing is added', async () => {
    await signIn(bart);
    const id = await createGroup();
    const res = await addMembers(id, ['bart', 'nikdo']);
    expect([res.status, res.body.code, res.body.errors]).toEqual([
      422,
      'VALIDATION_FAILED',
      [{ code: 'USER_UNKNOWN', pointer: '/userIds/1' }],
    ]);
    expect((await groups().findOne({ _id: id }))!.memberIds).toEqual([]);
  });

  it('CRS-015, R61: only students are added (a known teacher or admin is USER_UNKNOWN); a teacher who joined by code has no login in the detail', async () => {
    await signIn(bart, dana, carol);
    const id = await createGroup();
    const res = await addMembers(id, ['bart', 'dana', 'carol']);
    expect([res.status, res.body.errors]).toEqual([
      422,
      [
        { pointer: '/userIds/1', code: 'USER_UNKNOWN' },
        { pointer: '/userIds/2', code: 'USER_UNKNOWN' },
      ],
    ]);
    expect((await groups().findOne({ _id: id }))!.memberIds).toEqual([]);
    const code = await issueCode(id);
    expect((await join(code, dana)).status).toBe(200);
    expect((await addMembers(id, ['bart'])).status).toBe(200);
    const detail = await call('get', `/api/groups/${id}`, alice);
    expect(detail.body.members).toEqual([
      { id: 'bart', name: 'Bart Student', login: 'bart' },
      { id: 'dana', name: 'Dana Učitelka', login: null },
    ]);
  });

  it('CRS-015: known users are added once; the detail lists them by name with login (StudentSummary)', async () => {
    await signIn(bart, erik);
    const id = await createGroup();
    const first = await addMembers(id, ['erik', 'bart']);
    expect(first.status).toBe(200);
    const again = await addMembers(id, ['bart']);
    expect(again.body.memberIds).toEqual(['erik', 'bart']);
    expect(again.body.memberCount).toBe(2);
    expect(again.body.members).toEqual([
      { id: 'bart', name: 'Bart Student', login: 'bart' },
      { id: 'erik', name: 'Erik Student', login: 'erik' },
    ]);
    expectShape('course.yaml#/components/schemas/Group', again.body);
    expect((await addMembers(id, ['bart', 'bart'])).status).toBe(400); // uniqueItems
    expect((await addMembers(id, [])).status).toBe(400);
  });

  it('CRS-015: an addition over 2000 members is refused whole (422 GROUP_FULL, params.maxMembers)', async () => {
    await signIn(bart, erik);
    const id = await createGroup();
    const filler = Array.from({ length: MAX_MEMBERS - 1 }, (_, i) => `u-${i}`);
    await groups().updateOne({ _id: id }, { $set: { memberIds: filler } });
    const two = await addMembers(id, ['bart', 'erik']);
    expect([two.status, two.body.code, two.body.params]).toEqual([422, 'GROUP_FULL', { maxMembers: 2000 }]);
    expect((await groups().findOne({ _id: id }))!.memberIds).toHaveLength(MAX_MEMBERS - 1);
    // Exactly to the bound is fine; one already present does not count twice.
    expect((await addMembers(id, ['bart'])).status).toBe(200);
    expect((await addMembers(id, ['bart'])).status).toBe(200);
    expect((await addMembers(id, ['erik'])).body.code).toBe('GROUP_FULL');
  });

  it('removeGroupMember: 204, also for someone who is not a member; a malformed userId → 400', async () => {
    await signIn(bart);
    const id = await createGroup();
    await addMembers(id, ['bart']);
    expect((await call('delete', `/api/groups/${id}/members/bart`, alice)).status).toBe(204);
    expect((await call('delete', `/api/groups/${id}/members/bart`, alice)).status).toBe(204);
    expect((await groups().findOne({ _id: id }))!.memberIds).toEqual([]);
    expect((await call('delete', `/api/groups/${id}/members/${'x'.repeat(256)}`, alice)).status).toBe(400);
  });

  it('CRS-008: a moodle group is changed by nobody by hand (409 GROUP_SYNCED), the admin neither', async () => {
    const id = await createGroup();
    await groups().updateOne({ _id: id }, { $set: { source: 'moodle' } });
    for (const who of [alice, carol]) {
      for (const [method, url, body] of [
        ['put', `/api/groups/${id}`, { name: 'X', version: 1 }],
        ['post', `/api/groups/${id}/members`, { userIds: ['alice'] }],
        ['delete', `/api/groups/${id}/members/bart`, undefined],
        ['post', `/api/groups/${id}/join-code`, { validTo: at(60).toISOString() }],
        ['delete', `/api/groups/${id}/join-code`, undefined],
        ['delete', `/api/groups/${id}`, undefined],
      ] as const) {
        const res = await call(method, url, who, body);
        expect([url, method, res.status, res.body.code]).toEqual([url, method, 409, 'GROUP_SYNCED']);
      }
    }
  });
});

// ---------------------------------------------------------------------------------------------------------- CRS-016

describe('CRS-016: a chapter granted to a group is readable by its current members only', () => {
  let groupId: string;
  let chapterId: string;
  let quizId: string;

  beforeEach(async () => {
    await signIn(bart, erik);
    groupId = await createGroup();
    await addMembers(groupId, ['bart']);
    chapterId = await chapterOnlyFor(groupId);
    textHits.ids = [chapterId];
    const quiz = await call('post', '/api/quizzes', alice, {
      name: 'Kvíz ke kapitole',
      description: 'Opakování',
      chapterId,
      timeLimit: 10,
      maxAttempts: null,
      showCorrectAnswers: false,
      questions: [
        {
          type: 'SINGLE_CHOICE',
          questionText: 'Která kost je v lebce?',
          points: 1,
          options: [
            { itemId: 'a', text: 'A' },
            { itemId: 'b', text: 'B' },
          ],
          key: { type: 'SINGLE_CHOICE', correctItemId: 'b' },
        },
      ],
    });
    expect(quiz.status, JSON.stringify(quiz.body)).toBe(201);
    quizId = quiz.body.id as string;
    expect((await call('post', `/api/quizzes/${quizId}/publish`, alice, { version: quiz.body.version })).status).toBe(
      200,
    );
  });

  /** What `who` sees of the chapter: detail, list, list search, search, the quiz in the list and its summary. */
  async function sees(who: Who) {
    const ids = (res: request.Response) =>
      ((Array.isArray(res.body) ? res.body : res.body.elements) as { id: string }[]).map((e) => e.id);
    return {
      detail: (await call('get', `/api/chapters/${chapterId}`, who)).status,
      summary: (await call('get', `/api/chapters/${chapterId}/summary`, who)).status,
      list: ids(await call('get', '/api/chapters', who)).includes(chapterId),
      listSearch: ids(await call('get', '/api/chapters?searchText=text', who)).includes(chapterId),
      search: ids(await call('get', '/api/search/chapters?q=text', who)).includes(chapterId),
      quizList: ids(await call('get', '/api/quizzes', who)).includes(quizId),
      quiz: (await call('get', `/api/quizzes/${quizId}/summary`, who)).status,
    };
  }
  const visible = { detail: 200, summary: 200, list: true, listSearch: true, search: true, quizList: true, quiz: 200 };
  const hidden = {
    detail: 404,
    summary: 404,
    list: false,
    listSearch: false,
    search: false,
    quizList: false,
    quiz: 404,
  };

  it('CRS-016: bart ∈ G sees the chapter everywhere (detail, list, search, its quiz); erik ∉ G nowhere (404)', async () => {
    expect(await sees(bart)).toEqual(visible);
    expect(await sees(erik)).toEqual(hidden);
  });

  it('CRS-016: bart removed from G → the next request is 404 and the chapter leaves every list (no cache, S6)', async () => {
    expect((await call('get', `/api/chapters/${chapterId}`, bart)).status).toBe(200);
    expect((await call('delete', `/api/groups/${groupId}/members/bart`, alice)).status).toBe(204);
    expect(await sees(bart)).toEqual(hidden);
    // and back: added again → visible again
    await addMembers(groupId, ['bart']);
    expect(await sees(bart)).toEqual(visible);
  });

  it('CRS-016: erik joins G by code → sees it; a grant outside its interval gives nothing (CRS-003)', async () => {
    const code = await issueCode(groupId);
    expect((await join(code)).status).toBe(200);
    expect(await sees(erik)).toEqual(visible);
    // Replace the grant by one that starts tomorrow.
    await chapters().updateOne(
      { _id: chapterId },
      { $set: { 'accessGrants.0.validFrom': new Date(Date.now() + 24 * 3600_000) } },
    );
    expect(await sees(erik)).toEqual(hidden);
  });

  it('CRS-022 (#234): a user grant carries the user’s display name only (userName), null for an unknown user', async () => {
    await signIn(bart);
    const created = await call('post', `/api/chapters/${chapterId}/access-grants`, alice, {
      target: { type: 'user', userId: 'bart' },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.userName).toBe('Bart Student');
    expect(
      (
        await call('post', `/api/chapters/${chapterId}/access-grants`, alice, {
          target: { type: 'user', userId: 'nikdo' },
        })
      ).status,
    ).toBe(201);
    for (const who of [alice, carol]) {
      const res = await call('get', `/api/chapters/${chapterId}/access-grants`, who);
      const view = (res.body as Record<string, unknown>[]).map((g) => [
        (g['target'] as { type: string }).type,
        g['userName'],
        'groupName' in g,
      ]);
      expect(view).toEqual([
        ['group', undefined, true],
        ['user', 'Bart Student', false],
        ['user', null, false],
      ]);
      for (const g of res.body) expectShape('chapter.yaml#/components/schemas/ChapterAccessGrant', g);
      // Nothing else about the user: no login (preferred_username), roles or e-mail.
      expect(JSON.stringify(res.body)).not.toMatch(/"login"|"roles"|"email"/);
    }
  });

  it('listChapterAccessGrants names the group (groupName, ChapterAccessGrant shape)', async () => {
    const res = await call('get', `/api/chapters/${chapterId}/access-grants`, alice);
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ target: { type: 'group', groupId }, groupName: '1. ročník', active: true });
    for (const g of res.body) expectShape('chapter.yaml#/components/schemas/ChapterAccessGrant', g);
  });

  it('CoursesPublicApi.groupIdsOf: the groups of a user now; a user in no group → []', async () => {
    const api = app.get(CoursesPublicApi);
    const second = await createGroup('Druhá');
    await addMembers(second, ['bart']);
    expect([...(await api.groupIdsOf('bart'))].sort()).toEqual([groupId, second].sort());
    expect(await api.groupIdsOf('erik')).toEqual([]);
    expect(await api.groupIdsOf('')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------------------- CRS-017

describe('CRS-017: the join code belongs to the group, is valid from–to and is stored only as a keyed hash', () => {
  let groupId: string;
  beforeEach(async () => {
    groupId = await createGroup();
  });

  it('CRS-017: alice issues a code (8 chars, no look-alikes) → erik joins → 200 {groupId, name}; again → 200 (idempotent)', async () => {
    const issued = await call('post', `/api/groups/${groupId}/join-code`, alice, { validTo: at(60).toISOString() });
    expect(issued.status).toBe(201);
    expectShape('course.yaml#/components/schemas/JoinCodeIssued', issued.body);
    expect(issued.body).toMatchObject({ validFrom: null, validTo: at(60).toISOString(), active: true });
    const code = issued.body.code as string;
    expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    const joined = await join(code);
    expect(joined.status).toBe(200);
    expect(joined.body).toMatchObject({ groupId, name: '1. ročník', chapters: [], courses: [] });
    expectShape('course.yaml#/components/schemas/GroupJoinResult', joined.body);
    expect((await join(code)).body).toEqual(joined.body);
    expect((await groups().findOne({ _id: groupId }))!.memberIds).toEqual(['erik']);
    // The detail shows the code's state, never the code.
    const detail = await call('get', `/api/groups/${groupId}`, alice);
    expect(detail.body.joinCode).toEqual({
      validFrom: null,
      validTo: at(60).toISOString(),
      active: true,
      created: T0.toISOString(),
    });
    expect(JSON.stringify(detail.body)).not.toContain(code);
  });

  it('CRS-017: the code as typed: lower case, spaces and hyphens are fine; teachers and admins may join too', async () => {
    const code = await issueCode(groupId);
    const typed = `${code.slice(0, 4).toLowerCase()} - ${code.slice(4)}`;
    expect((await join(typed)).status).toBe(200);
    expect((await join(code, dana)).status).toBe(200);
    expect((await join(code, carol)).status).toBe(200);
    expect(normalizeCode(' ab-cd efgh ')).toBe('ABCDEFGH');
    expect(normalizeCode('ABCDEFG0')).toBeNull(); // 0 is not in the alphabet
    expect(normalizeCode('ABCDEFGHJ')).toBeNull();
  });

  it('CRS-017: no readable code in the database (the whole collection is searched), only HMAC under the app key', async () => {
    const code = await issueCode(groupId);
    const dump = JSON.stringify(await t.db.collection(GROUPS_COLLECTION).find().toArray());
    for (const form of [code, code.toLowerCase(), `${code.slice(0, 4)}-${code.slice(4)}`])
      expect(dump).not.toContain(form);
    const stored = (await groups().findOne({ _id: groupId }))!.joinCode!;
    expect(stored.hash).toBe(createHmac('sha256', DEV_GROUP_CODE_KEY).update(code).digest('hex'));
    expect(stored.hash).not.toBe(createHash('sha256').update(code).digest('hex')); // keyed, not a plain hash
    // Not in the logs nor the audit either (CRS-018: audited without the code).
    await join(code);
    await join('WRONG234');
    const logged = log.raw().slice(logMark);
    expect(logged).toContain('"event.action":"join"');
    expect(logged).not.toContain(code);
    expect(logged).not.toContain('WRONG234');
  });

  it('CRS-017: a new code voids the old one; a switched-off code stops at once; deleting twice → 204', async () => {
    const first = await issueCode(groupId);
    const second = await issueCode(groupId);
    expect(second).not.toBe(first);
    const old = await join(first);
    expect([old.status, old.body.code, old.body.params]).toEqual([422, 'JOIN_CODE_INVALID', undefined]);
    expect((await call('delete', `/api/groups/${groupId}/join-code`, alice)).status).toBe(204);
    expect((await call('delete', `/api/groups/${groupId}/join-code`, alice)).status).toBe(204);
    expect((await join(second)).body.code).toBe('JOIN_CODE_INVALID');
    expect((await call('get', `/api/groups/${groupId}`, alice)).body.joinCode).toBeNull();
  });

  it('CRS-017: the code applies inside [validFrom, validTo] on the server clock, bounds included', async () => {
    const code = await issueCode(groupId, at(120), at(60));
    clock.now = at(59, 59);
    expect((await join(code)).body.code).toBe('JOIN_CODE_INVALID'); // not valid yet
    clock.now = at(60);
    expect((await join(code)).status).toBe(200); // from validFrom, included
    clock.now = at(120);
    expect((await join(code, bart)).status).toBe(200); // to validTo, included
    clock.now = at(120, 1);
    const late = await join(code, dana);
    expect([late.status, late.body.code]).toEqual([422, 'JOIN_CODE_INVALID']); // expired
  });

  it('CRS-017: unknown, malformed, expired and switched-off codes answer the same (no hint which group had it)', async () => {
    const valid = await issueCode(groupId, at(10));
    const answers = [];
    for (const code of ['ZZZZZZZZ', 'not a code', '1234']) answers.push((await join(code, bart)).body);
    clock.now = at(11);
    answers.push((await join(valid, bart)).body);
    for (const body of answers) expect(body).toMatchObject({ status: 422, code: 'JOIN_CODE_INVALID' });
    expect(new Set(answers.map((b) => JSON.stringify({ ...b, instance: undefined })))).toHaveProperty('size', 1);
    expect((await join('x'.repeat(33), bart)).status).toBe(400); // GroupJoinInput maxLength 32
    expect((await call('post', '/api/groups/join', bart, { code: 'ABCDEFGH', groupId })).status).toBe(400);
  });

  it('R62: validTo must be after validFrom (or now) and at most a year ahead → 422 at /validTo', async () => {
    for (const body of [
      { validTo: T0.toISOString() },
      { validFrom: at(60).toISOString(), validTo: at(60).toISOString() },
      { validTo: at(60 * 24 * 367).toISOString() },
    ]) {
      const res = await call('post', `/api/groups/${groupId}/join-code`, alice, body);
      expect([res.status, res.body.errors]).toEqual([
        422,
        [{ pointer: '/validTo', code: 'JOIN_CODE_VALIDITY_INVALID' }],
      ]);
    }
    expect((await call('post', `/api/groups/${groupId}/join-code`, alice, {})).status).toBe(400);
    expect((await call('post', `/api/groups/${groupId}/join-code`, alice, { validTo: 'zítra' })).status).toBe(400);
    expect((await groups().findOne({ _id: groupId }))!.joinCode).toBeNull();
  });

  it('CRS-015: a valid code of a full group → 422 GROUP_FULL, nobody added, not counted as a failed attempt', async () => {
    const code = await issueCode(groupId);
    await groups().updateOne(
      { _id: groupId },
      { $set: { memberIds: Array.from({ length: MAX_MEMBERS }, (_, i) => `u-${i}`) } },
    );
    const full = await join(code);
    expect([full.status, full.body.code, full.body.params]).toEqual([422, 'GROUP_FULL', { maxMembers: 2000 }]);
    expect((await groups().findOne({ _id: groupId }))!.memberIds).not.toContain('erik');
    for (let i = 0; i < 12; i++) expect((await join(code)).body.code).toBe('GROUP_FULL');
    const attempts = await t.db.collection(JOIN_ATTEMPTS_COLLECTION).findOne({ _id: 'erik' as never });
    expect(attempts?.['attempts']).toEqual([]);
  });

  it('generateCode draws from the alphabet only (40 bits) – 2000 draws, no look-alike ever', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const c = generateCode();
      expect(c).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
      seen.add(c);
    }
    expect(seen.size).toBeGreaterThan(1990);
  });

  it('GROUP_CODE_KEY: required in production (≥ 32 characters, never the development key); a fixed key elsewhere', () => {
    expect(coursesOptionsSchema.safeParse({}).success).toBe(false); // NODE_ENV defaults to production (fail closed)
    expect(coursesOptionsSchema.safeParse({ GROUP_CODE_KEY: 'k'.repeat(31) }).success).toBe(false);
    expect(coursesOptionsSchema.safeParse({ NODE_ENV: 'production' }).success).toBe(false);
    expect(coursesOptionsSchema.safeParse({ NODE_ENV: 'production', GROUP_CODE_KEY: 'short' }).success).toBe(false);
    expect(coursesOptionsSchema.safeParse({ NODE_ENV: 'production', GROUP_CODE_KEY: DEV_GROUP_CODE_KEY }).success).toBe(
      false,
    );
    expect(coursesOptionsSchema.parse({ NODE_ENV: 'production', GROUP_CODE_KEY: 'k'.repeat(32) })).toEqual({
      groupCodeKey: 'k'.repeat(32),
    });
    expect(coursesOptionsSchema.parse({ NODE_ENV: 'test' })).toEqual({ groupCodeKey: DEV_GROUP_CODE_KEY });
  });
});

// ---------------------------------------------------------------------------------------------------------- CRS-018

describe('CRS-018: at most 10 failed join attempts per user per hour (fake clock, edges)', () => {
  let code: string;
  beforeEach(async () => {
    const id = await createGroup();
    code = await issueCode(id, at(60 * 24));
  });

  it('CRS-018: 10 wrong codes 10:00–10:30 are each 422; the 11th at 10:31 is 429 with Retry-After to 11:00, the right code too', async () => {
    for (let i = 0; i < 10; i++) {
      clock.now = i === 9 ? at(30) : at(i * 3);
      const res = await join('ZZZZZZZZ');
      expect([i + 1, res.status, res.body.code]).toEqual([i + 1, 422, 'JOIN_CODE_INVALID']); // the 10th is still judged
    }
    clock.now = at(31);
    const eleventh = await join('ZZZZZZZZ');
    expect([eleventh.status, eleventh.body.code]).toEqual([429, 'TOO_MANY_ATTEMPTS']);
    expect(eleventh.headers['retry-after']).toBe(String(29 * 60));
    expect(eleventh.body.params).toEqual({ retryAfterSeconds: 29 * 60 });
    const right = await join(code);
    expect([right.status, right.body.code]).toEqual([429, 'TOO_MANY_ATTEMPTS']);
    // Another user is not affected.
    expect((await join(code, bart)).status).toBe(200);
  });

  it('CRS-018: Mongo’s TTL monitor (server clock) never drops attempts the hour still counts, even 59 min ahead of the app clock', async () => {
    for (let i = 0; i < 10; i++) {
      clock.now = at(i);
      expect((await join('ZZZZZZZZ')).status).toBe(422);
    }
    clock.now = at(31);
    // What the TTL monitor does every 60 s: remove documents whose expiresAt is before the *server's* time. The real
    // time (CI flake on PR #226: the fake app clock lay a day behind it) and a server clock 59 min ahead of the app's.
    const sweep = (serverNow: Date) =>
      t.db.collection(JOIN_ATTEMPTS_COLLECTION).deleteMany({ expiresAt: { $lt: serverNow } });
    await sweep(new Date());
    await sweep(new Date(clock.now.getTime() + 59 * 60_000));
    expect((await join('ZZZZZZZZ')).status).toBe(429);
    const blocked = await join(code);
    expect([blocked.status, blocked.body.code]).toEqual([429, 'TOO_MANY_ATTEMPTS']);
  });

  it('CRS-018: at 10:59:59 still 429 (Retry-After 1); at 11:00:00 the oldest attempt has left the hour → the code works', async () => {
    for (let i = 0; i < 10; i++) {
      clock.now = at(i);
      expect((await join('ZZZZZZZZ')).status).toBe(422);
    }
    clock.now = at(59, 59);
    const almost = await join(code);
    expect([almost.status, almost.headers['retry-after']]).toEqual([429, '1']);
    clock.now = at(60);
    expect((await join(code)).status).toBe(200);
    // the rest of the ten (10:01…10:09) still count: one more wrong code is judged, the next is 429 until 11:01
    expect((await join('ZZZZZZZZ')).status).toBe(422);
    const again = await join('ZZZZZZZZ');
    expect([again.status, again.headers['retry-after']]).toEqual([429, '60']);
  });

  it('CRS-018: successes and full groups do not count; 9 failures + a success + 1 failure → the next is 429', async () => {
    for (let i = 0; i < 9; i++) expect((await join('ZZZZZZZZ')).status).toBe(422);
    expect((await join(code)).status).toBe(200);
    expect((await join(code)).status).toBe(200); // already a member: still not a failure
    expect((await join('ZZZZZZZZ')).status).toBe(422); // the 10th failure
    expect((await join('ZZZZZZZZ')).status).toBe(429);
  });

  it('CRS-018: a burst of 30 parallel wrong codes is judged at most 10 times (the rest 429), never once per request', async () => {
    const answers = await Promise.all(Array.from({ length: 30 }, () => join('ZZZZZZZZ')));
    const statuses = answers.map((a) => a.status);
    expect(statuses.filter((s) => s === 422)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(20);
  });

  it('CRS-018: success and failure are audited as join on group, the reason without the code', async () => {
    await join('ZZZZZZZZ');
    await join(code);
    const audit = logLines().filter((l) => l['event.dataset'] === 'mish.audit' && l['event.action'] === 'join');
    expect(audit.map((l) => [l['event.outcome'], l['mish.reason'] ?? null, l['user.id']])).toEqual([
      ['failure', 'JOIN_CODE_INVALID', 'erik'],
      ['success', null, 'erik'],
    ]);
  });
});

// ----------------------------------------------------------------------------------------- CRS-043: change of owner

describe('CRS-043: the admin hands a group to another teacher', () => {
  const change = (id: string, ownerId: string, version: number, who: Who = carol) =>
    call('put', `/api/groups/${id}/owner`, who, { ownerId, version });
  const ownerAudits = () =>
    logLines().filter((l) => l['event.dataset'] === 'mish.audit' && l['event.action'] === 'owner-changed');

  /** alice's group with bart in it, a join code and a chapter readable only through it. */
  async function handedOver() {
    await signIn(alice, dana, bart, erik);
    const id = await createGroup();
    expect((await addMembers(id, ['bart'])).status).toBe(200);
    const code = await issueCode(id);
    const chapter = await chapterOnlyFor(id);
    return { id, code, chapter };
  }

  it('only ownerId and version change: members, join code, grants and creator stay; audited owner-changed', async () => {
    const { id, code, chapter } = await handedOver();
    const before = (await groups().findOne({ _id: id }))!;
    const grants = (await chapters().findOne({ _id: chapter }))!.accessGrants;
    const res = await change(id, 'dana', 1);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ownerId: 'dana', ownerName: 'Dana Učitelka', creatorId: 'alice', version: 2 });
    expectShape('course.yaml#/components/schemas/Group', res.body);
    const after = (await groups().findOne({ _id: id }))!;
    expect(after).toEqual({
      ...before,
      ownerId: 'dana',
      version: 2,
      updated: after.updated,
      lastSave: { by: 'carol', version: 2 },
    });
    expect((await chapters().findOne({ _id: chapter }))!.accessGrants).toEqual(grants);
    expect(ownerAudits().map((l) => [l['event.outcome'], l['mish.entity.id'], l['user.id']])).toEqual([
      ['success', id, 'carol'],
    ]);
    // The students notice nothing: bart still reads the chapter, erik joins by the same code.
    expect((await call('get', `/api/chapters/${chapter}`, bart)).status).toBe(200);
    expect((await join(code)).status).toBe(200);
  });

  it('the new owner gets every right and the previous one none, also in the list, the names and the result filter', async () => {
    const { id } = await handedOver();
    expect((await change(id, 'dana', 1)).status).toBe(200);

    expect((await call('get', '/api/groups', dana)).body).toMatchObject({ total: 1, elements: [{ id }] });
    expect((await call('get', '/api/groups', alice)).body).toMatchObject({ total: 0 });
    for (const [method, url, body] of [
      ['get', '', undefined],
      ['put', '', { name: 'Moje', version: 2 }],
      ['post', '/members', { userIds: ['erik'] }],
      ['delete', '/members/bart', undefined],
      ['post', '/join-code', { validTo: at(60).toISOString() }],
      ['delete', '/join-code', undefined],
      ['delete', '', undefined],
    ] as const) {
      const res = await call(method, `/api/groups/${id}${url}`, alice, body);
      expect([res.status, res.body.code], `alice ${method} ${url}`).toEqual([404, 'NOT_FOUND']);
    }
    const api = app.get(CoursesPublicApi);
    const principal = (sub: string) => ({ sub, roles: new Set(['teacher']) }) as never;
    expect(await api.groupOwnerOf(id)).toBe('dana');
    expect(await api.memberIdsOf(id, principal('alice'))).toBeNull();
    expect(await api.memberIdsOf(id, principal('dana'))).toEqual(['bart']);
    expect(await api.grantableGroup(principal('alice'), id)).toBeNull();
    expect(await api.grantableGroup(principal('dana'), id)).toEqual({ id, name: '1. ročník' });

    expect((await call('get', `/api/groups/${id}`, dana)).status).toBe(200);
    expect((await call('put', `/api/groups/${id}`, dana, { name: 'Danina', version: 2 })).status).toBe(200);
    expect((await addMembers(id, ['erik'], dana)).status).toBe(200);
    expect((await call('delete', `/api/groups/${id}/members/erik`, dana)).status).toBe(204);
    await issueCode(id, at(60), null, dana);
    expect((await call('delete', `/api/groups/${id}/join-code`, dana)).status).toBe(204);
    expect((await call('delete', `/api/groups/${id}`, dana)).status).toBe(204);
  });

  it('the owner, another teacher and a student are refused, signed out too; nothing changes', async () => {
    const { id } = await handedOver();
    const before = await groups().findOne({ _id: id });
    for (const who of [alice, dana, bart]) {
      const res = await change(id, 'dana', 1, who);
      expect([res.status, res.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    }
    expect((await http().put(`/api/groups/${id}/owner`).send({ ownerId: 'dana', version: 1 })).status).toBe(401);
    expect(await groups().findOne({ _id: id })).toEqual(before);
  });

  it('an unknown user or a student is no new owner (422 OWNER_NOT_TEACHER); a missing group is 404', async () => {
    const { id } = await handedOver();
    for (const ownerId of ['nobody', 'bart']) {
      const res = await change(id, ownerId, 1);
      expect([res.status, res.body.errors]).toEqual([422, [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }]]);
    }
    expect((await groups().findOne({ _id: id }))!.ownerId).toBe('alice');
    expect((await change('0000000000000000000000ff', 'dana', 1)).status).toBe(404);
  });

  it('the same owner changes nothing and is not audited', async () => {
    const { id } = await handedOver();
    const before = await groups().findOne({ _id: id });
    const res = await change(id, 'alice', 1);
    expect([res.status, res.body.ownerId, res.body.version]).toEqual([200, 'alice', 1]);
    expect(await groups().findOne({ _id: id })).toEqual(before);
    expect(ownerAudits()).toEqual([]);
  });

  it('a stale version is 409; of two simultaneous changes exactly one is made', async () => {
    const { id } = await handedOver();
    await signIn(bearer('eva', ['teacher']));
    expect((await change(id, 'alice', 7)).body).toMatchObject({ code: 'VERSION_CONFLICT' });
    const both = await Promise.all([change(id, 'dana', 1), change(id, 'eva', 1)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.params).toEqual({ currentVersion: 2, savedBySelf: true });
    const won = both.find((r) => r.status === 200)!.body.ownerId as string;
    expect((await groups().findOne({ _id: id }))!.ownerId).toBe(won);
    expect(ownerAudits()).toHaveLength(1);
  });

  it('the handover is not stopped by the 200 groups of the new owner, nor by a group of the same name', async () => {
    const { id } = await handedOver();
    const now = new Date();
    await groups().insertMany(
      Array.from({ length: MAX_GROUPS_PER_OWNER }, () => ({
        _id: new ObjectId().toHexString(),
        name: '1. ročník',
        nameKey: '1. rocnik',
        description: null,
        source: 'manual' as const,
        ownerId: 'dana',
        creatorId: 'dana',
        creatorName: null,
        created: now,
        updated: now,
        version: 1,
        memberIds: [],
        joinCode: null,
      })),
    );
    expect((await change(id, 'dana', 1)).status).toBe(200);
    expect(await groups().countDocuments({ ownerId: 'dana' })).toBe(MAX_GROUPS_PER_OWNER + 1);
    expect((await call('post', '/api/groups', dana, { name: 'Navíc' })).body.code).toBe('GROUP_LIMIT_REACHED');
  });

  it('only the admin gets the owner’s name (ownerName), in the list and the detail; unknown = null', async () => {
    const { id } = await handedOver();
    const detail = await call('get', `/api/groups/${id}`, carol);
    expect(detail.body.ownerName).toBe('Alice Nováková');
    const list = await call('get', '/api/groups', carol);
    expect(list.body.elements[0].ownerName).toBe('Alice Nováková');
    expectShape('course.yaml#/components/schemas/Group', detail.body);
    expect((await call('get', `/api/groups/${id}`, alice)).body).not.toHaveProperty('ownerName');
    expect((await call('get', '/api/groups', alice)).body.elements[0]).not.toHaveProperty('ownerName');
    await groups().updateOne({ _id: id }, { $set: { ownerId: 'never-signed-in' } });
    expect((await call('get', `/api/groups/${id}`, carol)).body.ownerName).toBeNull();
    expect((await call('get', '/api/groups', carol)).body.elements[0].ownerName).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------- matrix (generated)

const GROUP_OPS = [
  'listGroups',
  'createGroup',
  'getGroup',
  'updateGroup',
  'deleteGroup',
  'addGroupMembers',
  'removeGroupMember',
  'createGroupJoinCode',
  'deleteGroupJoinCode',
  'joinGroup',
  'changeGroupOwner',
  'listMyGroups',
];
const cases = GROUP_OPS.flatMap((op) => cellCases(matrix, op, { writeStepConditions: ['group-manual'] }));

/** Seeds group g-1 (id g0…) with the case's facts: group-owner, group-manual (false = a moodle group). */
async function seedCase(c: CellCase, sub: string): Promise<string> {
  const conditions = c.resource(sub).conditions ?? {};
  const owner = conditions['group-owner'] === true ? sub : 'someone-else';
  const id = '0000000000000000000000a1';
  const now = new Date();
  await groups().insertOne({
    _id: id,
    name: 'Skupina',
    nameKey: 'skupina',
    description: null,
    source: conditions['group-manual'] === false ? 'moodle' : 'manual',
    ownerId: owner,
    creatorId: owner,
    creatorName: null,
    created: now,
    updated: now,
    version: 1,
    memberIds: ['bart'],
    joinCode: null,
  });
  return id;
}

async function callCase(c: CellCase) {
  const sub = `${c.role}-sub`;
  const id = await seedCase(c, sub);
  await signIn(bart, dana);
  const who = bearer(sub, [c.role]);
  const base = `/api/groups/${id}`;
  const before = await groups().findOne({ _id: id });
  const res = await (() => {
    switch (c.operationId) {
      case 'listGroups':
        return call('get', '/api/groups', who);
      case 'createGroup':
        return call('post', '/api/groups', who, { name: 'Nová' });
      case 'getGroup':
        return call('get', base, who);
      case 'updateGroup':
        return call('put', base, who, { name: 'Přejmenovaná', version: 1 });
      case 'deleteGroup':
        return call('delete', base, who);
      case 'addGroupMembers':
        return call('post', `${base}/members`, who, { userIds: ['bart'] });
      case 'removeGroupMember':
        return call('delete', `${base}/members/bart`, who);
      case 'createGroupJoinCode':
        return call('post', `${base}/join-code`, who, { validTo: at(60).toISOString() });
      case 'deleteGroupJoinCode':
        return call('delete', `${base}/join-code`, who);
      case 'listMyGroups':
        return call('get', '/api/groups/memberships', who);
      case 'joinGroup':
        return call('post', '/api/groups/join', who, { code: 'ZZZZZZZZ' });
      case 'changeGroupOwner':
        return call('put', `${base}/owner`, who, { ownerId: 'dana', version: 1 });
      default:
        throw new Error(`no call for ${c.operationId}`);
    }
  })();
  return { id, before, res };
}

/**
 * The status a denied case answers. The matrix says 403 for a teacher's write on a group they do not own (`group.edit`
 * and `group.delete` have no denyAs); CRS-019 (Q14 B) makes a foreign group not exist for a teacher, which the loader
 * does (access.ts `visibleTo`): 404 at the load step, before the condition step. Only that one shape is remapped.
 */
function deniedStatus(c: CellCase & { expected: { allowed: false } }): { status: number; code: string } {
  const roleGate = requiredRoles(matrix, c.operationId);
  if (roleGate.length > 0 && !roleGate.includes(c.role)) return { status: c.expected.status, code: 'ROLE_REQUIRED' };
  if (c.expected.status === 409) return { status: 409, code: 'GROUP_SYNCED' };
  if (c.role === 'teacher' && !c.holding.includes('group-owner')) return { status: 404, code: 'NOT_FOUND' };
  return { status: c.expected.status, code: c.expected.status === 404 ? 'NOT_FOUND' : 'NOT_PERMITTED' };
}

describe('groups: every matrix cell over HTTP (generated)', () => {
  it.each(cases.filter((c) => c.shadowedBy === undefined).map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const { id, before, res } = await callCase(c);
    if (c.operationId === 'listGroups' && requiredRoles(matrix, 'listGroups').includes(c.role)) {
      expect(res.status).toBe(200);
      const ids = (res.body.elements as { id: string }[]).map((e) => e.id);
      expect(ids.includes(id)).toBe(c.expected.allowed);
      expect(res.body.total).toBe(c.expected.allowed ? 1 : 0);
      return;
    }
    if (c.operationId === 'joinGroup') {
      // Every signed-in role may try a code (R62); the code is judged after the matrix: 422 for this wrong one.
      expect(c.expected.allowed).toBe(true);
      expect([res.status, res.body.code]).toEqual([422, 'JOIN_CODE_INVALID']);
      return;
    }
    if (c.expected.allowed) {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    const { status, code } = deniedStatus(c as CellCase & { expected: { allowed: false } });
    expect([res.status, res.body.code]).toEqual([status, code]);
    // A refused call changes nothing (AUTH-011).
    expect(await groups().findOne({ _id: id })).toEqual(before);
  });

  it.each(
    cases.filter((c) => c.shadowedBy !== undefined).map((c) => [`${c.name} → allowed by ${c.shadowedBy}`, c] as const),
  )('%s', async (_, c) => {
    const { id, res } = await callCase(c);
    if (c.operationId === 'listGroups') {
      expect((res.body.elements as { id: string }[]).map((e) => e.id)).toContain(id);
    } else {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    }
  });

  it('anonymous → 401 on every group route', async () => {
    for (const [method, url] of [
      ['get', '/api/groups'],
      ['post', '/api/groups'],
      ['get', '/api/groups/0000000000000000000000a1'],
      ['post', '/api/groups/join'],
    ] as const) {
      expect((await http()[method](url)).status).toBe(401);
    }
  });

  it('the generated cases cover every group operation of course.yaml that has a route (courses: course-ops.test.ts)', () => {
    const contract = parse(fs.readFileSync(path.join(repoRoot, 'docs/api/course.yaml'), 'utf8')) as {
      paths: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string }>>;
    };
    const served = Object.values(contract.paths).flatMap((p) =>
      Object.values(p)
        .filter((o) => o['x-mish-status'] !== 'planned')
        .map((o) => o.operationId)
        .filter((id): id is string => typeof id === 'string'),
    );
    expect(served.filter((id) => !id.includes('Course')).sort()).toEqual([...GROUP_OPS].sort());
  });

  it('covers every cell of group.* except group.sync (Moodle, after v1, no operation)', () => {
    const covered = new Set(cases.map((c) => `${c.action}/${c.role}`));
    const actions = [...matrix.actions.keys()].filter((a) => a.startsWith('group.') && a !== 'group.sync');
    expect(actions.length).toBe(8);
    for (const a of actions)
      for (const role of ['student', 'teacher', 'admin'] as const)
        expect(covered, `${a}/${role}`).toContain(`${a}/${role}`);
  });
});

// ---------------------------------------------------------------------------------------------------- migration

describe('index migration of groups', () => {
  it('creates the memberIds, unique code hash and TTL indexes, and a second run applies nothing', async () => {
    const db = await testDatabase(inject('mongoUrl'));
    try {
      expect(await runMigrations({ url: db.url })).toContain('20261201000700-groups-indexes.cjs');
      const indexes = await db.db.collection(GROUPS_COLLECTION).indexes();
      expect(indexes.map((i) => i.name)).toEqual(
        expect.arrayContaining(['memberIds', 'joinCode_hash', 'ownerId_nameKey']),
      );
      expect(indexes.find((i) => i.name === 'joinCode_hash')).toMatchObject({ unique: true });
      expect(
        (await db.db.collection(JOIN_ATTEMPTS_COLLECTION).indexes()).find((i) => i.name === 'expiresAt_ttl'),
      ).toMatchObject({
        expireAfterSeconds: 0,
      });
      expect(
        (await db.db.collection('chapters_groups').indexes()).find((i) => i.name === 'expiresAt_ttl'),
      ).toMatchObject({
        expireAfterSeconds: 0,
      });
      expect(await runMigrations({ url: db.url })).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('two groups never hold the same code hash (unique index): a colliding draw is drawn again', async () => {
    const a = await createGroup('A');
    await issueCode(a);
    const hash = (await groups().findOne({ _id: a }))!.joinCode!.hash;
    const b = await createGroup('B');
    await expect(
      groups().updateOne({ _id: b }, { $set: { joinCode: { hash, validFrom: null, validTo: at(60), created: T0 } } }),
    ).rejects.toThrow(/duplicate key/);
    // createGroupJoinCode: the first draw of B collides with A's code → drawn again → 201 with another code.
    const hasher = (app.get(GroupsService) as unknown as { hasher: { hash: (c: string) => string } }).hasher;
    const spy = vi.spyOn(hasher, 'hash').mockReturnValueOnce(hash);
    try {
      const res = await call('post', `/api/groups/${b}/join-code`, alice, { validTo: at(60).toISOString() });
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
    const stored = (await groups().findOne({ _id: b }))!.joinCode!.hash;
    expect(stored).not.toBe(hash);
  });
});
