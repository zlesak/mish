import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import { cellCases, loadMatrix, OUTBOX_COLLECTION, requiredRoles, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { defaultFlagValues } from '@mish/flags';
import { FlagsModule } from '../../../src/modules/flags';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { ChaptersModule } from '../../../src/modules/chapters';
import { ModelsModule, ModelsPublicApi, type PublishedModelRef } from '../../../src/modules/models';
import { OperationsModule } from '../../../src/modules/operations';
import { PingModule } from '../../../src/modules/ping';
import { SearchModule } from '../../../src/modules/search';
import { UsersModule, UsersPublicApi } from '../../../src/modules/users/index';
import {
  cleanName,
  LAST_SEEN_INTERVAL_MS,
  MAX_NAME_LENGTH,
  seenUserFrom,
  USERS_COLLECTION,
  type KnownUserDocument,
} from '../../../src/modules/users/user';
import { USERS_CLOCK, UsersService } from '../../../src/modules/users/users.service';
import { HITS, MISSES, SEARCHED_NAME } from '../../shared/name-queries';

// The users module (M2-9, ADR 0005 R32, #113) in the app's composition: known users written by authenticated
// requests (at most once per 15 min, clock test), listUsers for the admin only, names from the verified token only,
// and the real owner checks of `chapters` and `models` (the interim fail-closed adapters are gone).

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();
const T0 = new Date('2026-11-29T10:00:00.000Z');
const clock = { now: T0 };

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const log = captureLogger();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      PingModule,
      OperationsModule,
      UsersModule,
      ModelsModule,
      // The Moodle import route sits behind the `chapters.moodle-import` flag (M2-11): FEATURE_FLAGS must exist.
      FlagsModule.forRoot(defaultFlagValues()),
      ChaptersModule,
      SearchModule,
    ],
  })
    .overrideProvider(USERS_CLOCK)
    .useValue(() => clock.now)
    // Chapter writes need a published model; the models module's own routes are not affected by this override.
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
  clock.now = T0;
  for (const c of [USERS_COLLECTION, 'chapters', 'models_models', OUTBOX_COLLECTION, 'kit_idempotency'])
    await t.db.collection(c).deleteMany({});
  // A fresh in-process memo per test: the memo is the hot-path skip, the database condition is the rule.
  (app.get(UsersService) as unknown as { written: Map<string, number> }).written.clear();
});

const http = () => request(app.getHttpServer());
const users = () => t.db.collection<KnownUserDocument>(USERS_COLLECTION);
const bearer = async (sub: string, roles: string[], claims: Record<string, unknown> = {}) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles, claims })}`,
});
const alice = () => bearer('alice', ['teacher'], { name: 'Alice Nováková', preferred_username: 'alice' });
const dana = () => bearer('dana', ['teacher'], { preferred_username: 'dana' });
const bart = () => bearer('bart', ['student'], { name: 'Bart Student' });
const carol = () => bearer('carol', ['admin'], { name: 'Carol Správcová' });
/** Any authenticated request: the chapter list (every role may call it). */
const signIn = async (who: () => Promise<Record<string, string>>) => {
  const res = await http()
    .get('/api/chapters')
    .set(await who());
  expect(res.status).toBe(200);
};
const listUsers = async (query: string, who = carol) =>
  http()
    .get(`/api/users${query}`)
    .set(await who());

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'users.yaml']) {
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

// ------------------------------------------------------------------------------------------------------- listUsers

describe('DEVCR-M2-9 MINOR-1: a control character in listUsers?q is 400, never 500', () => {
  it('q with a NUL or ESC → 400 REQUEST_INVALID (parameter q)', async () => {
    for (const q of ['a\u0000b', '\u0000', '\u001b[1m']) {
      const res = await listUsers(`?role=teacher&q=${encodeURIComponent(q)}`);
      expect([JSON.stringify(q), res.status, res.body.code, res.body.errors?.[0]?.parameter]).toEqual([
        JSON.stringify(q),
        400,
        'REQUEST_INVALID',
        'q',
      ]);
    }
  });
});

describe('listUsers (R32, #113, user.read-teachers)', () => {
  it('alice (teacher) → 403; carol (admin) gets alice and dana after they signed in, not the student bart', async () => {
    expect((await listUsers('?role=teacher', alice)).status).toBe(403);
    expect((await listUsers('?role=teacher', alice)).body.code).toBe('ROLE_REQUIRED');
    expect((await listUsers('?role=teacher')).body).toEqual({ total: 0, page: 0, elements: [] });
    await signIn(alice);
    await signIn(dana);
    await signIn(bart);
    const res = await listUsers('?role=teacher');
    expect(res.status).toBe(200);
    expectShape('users.yaml#/components/schemas/KnownUserPage', res.body);
    expect(res.body.total).toBe(2);
    expect(res.body.elements).toEqual([
      // v1.1 (V11-7, R61): the login (preferred_username) is recorded and listed too.
      { id: 'alice', name: 'Alice Nováková', login: 'alice', roles: ['teacher'], lastSeen: T0.toISOString() },
      { id: 'dana', name: 'dana', login: 'dana', roles: ['teacher'], lastSeen: T0.toISOString() },
    ]);
  });

  it('q is a substring of the name without case or diacritics; sorted by name; paged', async () => {
    await signIn(alice);
    await signIn(dana);
    expect((await listUsers('?role=teacher&q=NOVAK')).body.elements.map((u: { id: string }) => u.id)).toEqual([
      'alice',
    ]);
    expect((await listUsers('?role=teacher&q=.*')).body.elements).toEqual([]);
    const page = await listUsers('?role=teacher&size=1&page=1');
    expect(page.body).toMatchObject({ total: 2, page: 1 });
    expect(page.body.elements.map((u: { id: string }) => u.id)).toEqual(['dana']);
  });

  it('400 without role or with a role other than teacher', async () => {
    expect((await listUsers('')).status).toBe(400);
    expect((await listUsers('?role=student')).status).toBe(400);
    expect((await listUsers('?role=teacher&size=101')).status).toBe(400);
  });

  it('anonymous → 401', async () => {
    expect((await http().get('/api/users?role=teacher')).status).toBe(401);
  });
});

// ------------------------------------------------------------------------- searchPeople, getPerson (#1061, AUTH-028)

describe('a person for the admin (#1061, AUTH-028, AUD-013)', () => {
  const people = async (query: string, who = carol) =>
    http()
      .get(`/api/users/people${query}`)
      .set(await who());
  const person = async (id: string, who = carol) =>
    http()
      .get(`/api/users/people/${id}`)
      .set(await who());
  const audits = () =>
    log.lines().filter((l) => l['event.dataset'] === 'mish.audit' && l['event.action'] === 'user.read-people');

  it('finds every role by part of the name or login without diacritics; namesakes differ by login; paged', async () => {
    await signIn(alice);
    await signIn(bart);
    await signIn(() => bearer('a-2', ['student'], { name: 'Alice Nováková', preferred_username: 'novakova2' }));
    const res = await people('?q=novak');
    expect(res.status).toBe(200);
    expectShape('users.yaml#/components/schemas/PersonPage', res.body);
    expect(res.body).toEqual({
      total: 2,
      page: 0,
      elements: [
        // No lastSeen: only getPerson, which is audited, says when somebody was last in MISH.
        { id: 'a-2', name: 'Alice Nováková', login: 'novakova2', roles: ['student'] },
        { id: 'alice', name: 'Alice Nováková', login: 'alice', roles: ['teacher'] },
      ],
    });
    expect((await people('?q=novakova2')).body.total).toBe(1);
    expect((await people('?q=novak&size=1&page=1')).body.elements.map((u: { id: string }) => u.id)).toEqual(['alice']);
    expect((await people('?q=.*.*')).body.elements).toEqual([]);
  });

  it('every word must be in the name or the login, in any order; words past the fifth are left out', async () => {
    await signIn(alice);
    await signIn(bart);
    const found = async (q: string) =>
      (await people(`?q=${encodeURIComponent(q)}`)).body.elements.map((u: { id: string }) => u.id);
    expect(await found('novakova alice')).toEqual(['alice']);
    expect(await found('  nova   a ')).toEqual(['alice']);
    expect(await found('student alice')).toEqual([]);
    expect(await found('ali .*')).toEqual([]);
    expect(await found('a l i c e zzz')).toEqual(['alice']);
    expect((await people('?q=%20a%20')).status).toBe(400);
    // Spaces and repeats do not make the minimum: "a a" would find almost everybody.
    for (const q of ['a a', 'a a a', 'ab ab'])
      expect((await people(`?q=${encodeURIComponent(q)}`)).status, q).toBe(400);
    expect((await people('?q=li%20wu')).status).toBe(200);
  });

  it('400 naming q or size: q missing or shorter than 3 characters, size above 50', async () => {
    for (const [query, parameter] of [
      ['', 'q'],
      ['?q=no', 'q'],
      ['?q=nov&size=51', 'size'],
    ] as const) {
      const res = await people(query);
      expect([query, res.status, res.body.errors?.[0]?.parameter]).toEqual([query, 400, parameter]);
    }
  });

  it('getPerson gives the five fields and audits the opening of somebody else; searching does not', async () => {
    await signIn(alice);
    await signIn(carol);
    const before = audits().length;
    await people('?q=nova');
    expect(audits()).toHaveLength(before);
    const res = await person('alice');
    expect(res.status).toBe(200);
    expectShape('users.yaml#/components/schemas/KnownUser', res.body);
    expect(res.body).toEqual({
      id: 'alice',
      name: 'Alice Nováková',
      login: 'alice',
      roles: ['teacher'],
      lastSeen: T0.toISOString(),
    });
    expect(audits().slice(before)).toEqual([
      expect.objectContaining({
        'user.id': 'carol',
        'mish.entity.type': 'user',
        'mish.entity.id': 'alice',
        'event.outcome': 'success',
      }),
    ]);
    expect((await person('carol')).status).toBe(200);
    expect(audits()).toHaveLength(before + 1);
    expect((await person('nobody')).status).toBe(404);
    expect(audits()).toHaveLength(before + 1);
  });

  it('teacher and student get 403, anonymous 401', async () => {
    await signIn(alice);
    for (const who of [alice, bart]) {
      expect((await people('?q=nova', who)).status).toBe(403);
      expect((await person('alice', who)).status).toBe(403);
    }
    expect((await http().get('/api/users/people?q=nova')).status).toBe(401);
    expect((await http().get('/api/users/people/alice')).status).toBe(401);
  });
});

// ----------------------------------------------------------------------------------------- recording (R32, clock)

describe('known users are recorded at most once per 15 minutes (clock)', () => {
  it('lastSeen moves only after 15 minutes, never on requests in between', async () => {
    await signIn(alice);
    expect((await users().findOne({ _id: 'alice' }))!.lastSeen).toEqual(T0);
    clock.now = new Date(T0.getTime() + LAST_SEEN_INTERVAL_MS - 1);
    await signIn(alice);
    expect((await users().findOne({ _id: 'alice' }))!.lastSeen).toEqual(T0);
    clock.now = new Date(T0.getTime() + LAST_SEEN_INTERVAL_MS);
    await signIn(alice);
    expect((await users().findOne({ _id: 'alice' }))!.lastSeen).toEqual(clock.now);
  });

  it('the limit holds in the database too: another instance (empty memo) does not write inside the interval', async () => {
    const service = app.get(UsersService);
    const user = { sub: 'alice', name: 'Alice', login: null, roles: ['teacher' as const] };
    expect(await service.record(user)).toBe(true);
    const other = new UsersService(app.get(UsersService)['mongo' as never], () => new Date(T0.getTime() + 60_000));
    expect(await other.record({ ...user, name: 'Changed' })).toBe(false);
    expect((await users().findOne({ _id: 'alice' }))!.name).toBe('Alice');
    const later = new UsersService(
      app.get(UsersService)['mongo' as never],
      () => new Date(T0.getTime() + LAST_SEEN_INTERVAL_MS),
    );
    expect(await later.record({ ...user, name: 'Changed' })).toBe(true);
    expect((await users().findOne({ _id: 'alice' }))!.name).toBe('Changed');
  });

  it('a refused request (guard 403) and a public route record nothing', async () => {
    await listUsers('?role=teacher', bart);
    const ping = await http()
      .get('/api/ping')
      .set(await bart());
    expect(ping.status).toBe(200);
    expect(await users().countDocuments()).toBe(0);
  });
});

// ------------------------------------------------------------------------- the name only from the verified token

describe('names come only from the token the guard verified (hardening)', () => {
  const unsigned = (sub: string) => {
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    return `Bearer ${part({ alg: 'none', typ: 'JWT' })}.${part({
      sub,
      name: 'Mallory',
      realm_access: { roles: ['teacher'] },
      iss: 'https://localhost:9443/auth/realms/mish',
      aud: 'mish-api',
      exp: now + 300,
    })}.`;
  };

  it('a forged or unsigned token writes no user, on a protected route (401) or a public one', async () => {
    const forged = `Bearer ${await issuer.forgedToken({ sub: 'mallory', roles: ['teacher'], claims: { name: 'Mallory' } })}`;
    for (const auth of [forged, unsigned('mallory')]) {
      expect((await http().get('/api/chapters').set('Authorization', auth)).status).toBe(401);
      expect((await http().get('/api/ping').set('Authorization', auth)).status).toBe(200);
    }
    // A valid token on a public route is not a verified request either.
    expect(
      (
        await http()
          .get('/api/ping')
          .set(await alice())
      ).status,
    ).toBe(200);
    expect(await users().countDocuments()).toBe(0);
  });

  it('seenUserFrom: the id is the verified principal; a payload for someone else writes nothing', async () => {
    const header = (await bearer('user-a', ['teacher'], { name: 'User A' })).Authorization;
    expect(seenUserFrom('user-a', header)).toEqual({ sub: 'user-a', name: 'User A', login: null, roles: ['teacher'] });
    expect(seenUserFrom('user-b', header)).toBeNull();
    expect(seenUserFrom(undefined, header)).toBeNull();
    expect(seenUserFrom('user-a', undefined)).toBeNull();
    expect(seenUserFrom('user-a', 'Bearer not-a-jwt')).toBeNull();
    expect(seenUserFrom('user-a', `Bearer a.${Buffer.from('[1]').toString('base64url')}.c`)).toBeNull();
  });

  it('name/preferred_username are untrusted text: control and bidi characters gone, capped, markup kept as text', async () => {
    expect(cleanName('Ali\u0000ce‮​  <b>X</b>\n')).toBe('Ali ce <b>X</b>');
    expect(cleanName('x'.repeat(MAX_NAME_LENGTH + 50))).toHaveLength(MAX_NAME_LENGTH);
    expect(cleanName('\u0007 \t')).toBeNull();
    expect(cleanName(42)).toBeNull();
    await signIn(() => bearer('eve', ['teacher'], { name: `‮eve\u0000${'y'.repeat(500)}` }));
    const eve = (await users().findOne({ _id: 'eve' }))!;
    expect(eve.name.startsWith('eve y')).toBe(true);
    expect(eve.name).toHaveLength(MAX_NAME_LENGTH);
    // no name claims at all: preferred_username, then the sub
    await signIn(() => bearer('frank', ['teacher'], { name: '  ' }));
    expect((await users().findOne({ _id: 'frank' }))!.name).toBe('frank');
  });
});

// --------------------------------------------------------------------------- owner checks of chapters and models

describe('changeChapterOwner / changeModelOwner use the known teachers (interim adapters replaced)', () => {
  const seedChapter = async () => {
    const now = new Date();
    await t.db.collection('chapters').insertOne({
      _id: 'ch-1' as never,
      name: 'Lebka',
      nameKey: 'lebka',
      description: null,
      content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'x' } }] },
      mainModelId: 'm-1',
      subchapterModels: [],
      modelIds: ['m-1'],
      state: 'draft',
      ownerId: 'alice',
      creatorId: 'alice',
      creatorName: null,
      created: now,
      updated: now,
      version: 1,
      accessGrants: [],
    });
  };
  const seedModel = async () => {
    const id = new ObjectId();
    const now = new Date();
    await t.db.collection('models_models').insertOne({
      _id: id,
      name: 'Lebka',
      nameKey: 'lebka',
      description: null,
      studentDescription: null,
      state: 'draft',
      processingState: 'ready',
      processingOperationId: null,
      creatorId: 'alice',
      creatorName: null,
      ownerId: 'alice',
      created: now,
      updated: now,
      version: 1,
      files: { id: 'f-1', name: 'organ.glb', senseType: 'MODEL', relatedFiles: [] },
      fileIds: ['f-1'],
      mainTexture: null,
      otherTextures: [],
      hasTextures: false,
      pending: null,
      usage: { chapters: [] },
    });
    return id.toHexString();
  };

  it('a known teacher becomes the owner; a known student and an unknown sub → 422 OWNER_NOT_TEACHER', async () => {
    await seedChapter();
    const modelId = await seedModel();
    await signIn(dana);
    await signIn(bart);
    for (const path of ['/api/chapters/ch-1/owner', `/api/models/${modelId}/owner`]) {
      for (const ownerId of ['bart', 'nobody']) {
        const refused = await http()
          .put(path)
          .set(await carol())
          .send({ ownerId, version: 1 });
        expect([path, ownerId, refused.status, refused.body.errors]).toEqual([
          path,
          ownerId,
          422,
          [{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }],
        ]);
      }
      const ok = await http()
        .put(path)
        .set(await carol())
        .send({ ownerId: 'dana', version: 1 });
      expect([path, ok.status]).toEqual([path, 200]);
      expect(ok.body.ownerId).toBe('dana');
    }
  });
});

// ----------------------------------------------------------------------------- creatorName from known users (#91)

describe('creatorName of a new chapter comes from the known users (author column, filter and sort of the listing)', () => {
  const createAs = async (who: () => Promise<Record<string, string>>, name: string) => {
    const res = await http()
      .post('/api/chapters')
      .set(await who())
      .send({
        name,
        description: null,
        content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'text' } }] },
        mainModelId: 'm-1',
        subchapterModels: [],
      });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body as { id: string; creatorName: string | null };
  };
  const listing = async (query: string) =>
    (
      await http()
        .get(`/api/chapters${query}`)
        .set(await carol())
    ).body.elements as { id: string; creatorName: string | null }[];

  it('the author column, the creatorName filter and the creatorName sort work on real data through the API', async () => {
    const a = await createAs(alice, 'Lebka');
    const d = await createAs(dana, 'Mozek');
    expect(a.creatorName).toBe('Alice Nováková');
    expect(d.creatorName).toBe('dana');
    expect((await listing('?sortBy=name')).map((c) => [c.id, c.creatorName])).toEqual([
      [a.id, 'Alice Nováková'],
      [d.id, 'dana'],
    ]);
    expect((await listing('?creatorName=nováK')).map((c) => c.id)).toEqual([a.id]);
    expect((await listing('?sortBy=creatorName&sortDir=desc')).map((c) => c.id)).toEqual([d.id, a.id]);
    expect((await listing('?sortBy=creatorName&sortDir=asc')).map((c) => c.id)).toEqual([a.id, d.id]);
  });

  it('a creator who is not known (the record could not be written) gets null, never a guess', async () => {
    const api = app.get(UsersPublicApi);
    const spy = vi.spyOn(api, 'displayNames').mockResolvedValue(new Map());
    try {
      expect((await createAs(alice, 'Pánev')).creatorName).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

// ------------------------------------------------------------------------------------------------- public API

describe('UsersPublicApi', () => {
  it('displayNames of known users; erase removes the record (#110) and a later request records again', async () => {
    await signIn(alice);
    await signIn(dana);
    const api = app.get(UsersPublicApi);
    expect([...(await api.displayNames(['alice', 'dana', 'nobody', 'alice']))].sort()).toEqual([
      ['alice', 'Alice Nováková'],
      ['dana', 'dana'],
    ]);
    expect(await api.isTeacher('alice')).toBe(true);
    await api.erase('alice');
    expect(await api.isTeacher('alice')).toBe(false);
    expect(await users().findOne({ _id: 'alice' })).toBeNull();
    await signIn(alice);
    expect(await api.isTeacher('alice')).toBe(true);
  });
});

// ------------------------------------------------------------------------------- searchStudents (v1.1, V11-7)

describe('AUTH-026: searchStudents – students to add to a group (R61, S7)', () => {
  /** Signs in a student with a display name and a login (preferred_username). */
  const student = (sub: string, name: string, login: string) => () =>
    bearer(sub, ['student'], { name, preferred_username: login });
  const teacherWithStudent = () =>
    bearer('dana', ['student', 'teacher'], { name: 'Dana Barová', preferred_username: 'dana' });
  const search = async (q: string, who = alice, extra = '') =>
    http()
      .get(`/api/users/students?q=${encodeURIComponent(q)}${extra}`)
      .set(await who());

  beforeEach(async () => {
    await signIn(student('bart', 'Bart Student', 'bart'));
    await signIn(student('erik', 'Erik Šťastný', 'erik.s'));
    await signIn(teacherWithStudent);
    await signIn(alice);
    await signIn(carol);
  });

  it('AUTH-026: alice q=bar → [{id: bart, name, login: bart}] only (id, name, login; no roles, lastSeen, email)', async () => {
    const res = await search('bar');
    expect(res.status).toBe(200);
    // Dana Barová matches the name but has `teacher`: never in a student search.
    expect(res.body).toEqual([{ id: 'bart', name: 'Bart Student', login: 'bart' }]);
    expectShape('users.yaml#/paths/~1users~1students/get/responses/200/content/application~1json/schema', res.body);
  });

  it('#733: listUsers, searchStudents and searchTeachers find a name however its letters and spaces are typed', async () => {
    await signIn(() => bearer('ss', ['student'], { name: SEARCHED_NAME }));
    await signIn(() => bearer('ts', ['teacher'], { name: SEARCHED_NAME }));
    const found = async (url: string, q: string) => {
      const res = await http()
        .get(url)
        .query({ q })
        .set(await (url.includes('role=') ? carol() : alice()));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return ((res.body.elements ?? res.body) as { id: string }[]).map((u) => u.id);
    };
    for (const [url, id] of [
      ['/api/users?role=teacher', 'ts'],
      ['/api/users/students', 'ss'],
      ['/api/users/teachers', 'ts'],
    ] as const) {
      for (const q of HITS) expect(await found(url, q), `${url} ${q}`).toEqual([id]);
      for (const q of MISSES) expect(await found(url, q), `${url} ${q}`).toEqual([]);
    }
  });

  it('AUTH-026: name or login, without case or diacritics, literally (not a regex); the admin may search too', async () => {
    expect((await search('STASTN')).body).toEqual([{ id: 'erik', name: 'Erik Šťastný', login: 'erik.s' }]);
    expect((await search('ik.s')).body.map((u: { id: string }) => u.id)).toEqual(['erik']);
    expect((await search('i.s')).body).toEqual([]); // `.` is a literal dot, not "any character"
    expect((await search('.*.')).body).toEqual([]);
    expect((await search('stud', carol)).body.map((u: { id: string }) => u.id)).toEqual(['bart']);
  });

  it('AUTH-026: q shorter than 3 characters after trimming → 400 REQUEST_INVALID naming q; no q → 400', async () => {
    // DEVCR-V11-7 MAJOR-1: measured after normalization – combining marks alone would become "" and match everyone.
    for (const q of ['ba', '  ba  ', '', '   ', '\u0301\u0301\u0301', 'b\u0301\u0301', ' \u0301a\u0301b\u0301 ']) {
      const res = await search(q);
      expect(res.status, JSON.stringify(q)).toBe(400);
      expect(res.body.code).toBe('REQUEST_INVALID');
      expect(res.body.errors[0].parameter).toBe('q');
    }
    const none = await http()
      .get('/api/users/students')
      .set(await alice());
    expect([none.status, none.body.errors[0].parameter]).toEqual([400, 'q']);
    expect((await search('a'.repeat(101))).status).toBe(400);
    expect((await search('ba\u0000r')).status).toBe(400);
  });

  it('AUTH-026: at most 20 results (size ≤ 20, default 20), sorted by name, no total', async () => {
    for (let i = 0; i < 25; i++) {
      const n = String(i).padStart(2, '0');
      await signIn(student(`s-${n}`, `Student ${n}`, `stud${n}`));
    }
    const res = await search('student');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body).toHaveLength(20);
    expect(res.body[0]).toEqual({ id: 'bart', name: 'Bart Student', login: 'bart' });
    expect((await search('student', alice, '&size=5')).body).toHaveLength(5);
    expect((await search('student', alice, '&size=21')).status).toBe(400);
    expect((await search('student', alice, '&size=0')).status).toBe(400);
  });

  it('AUTH-026: a student may not search (403 ROLE_REQUIRED); listUsers stays admin-only (alice 403)', async () => {
    const res = await search('bar', student('bart', 'Bart Student', 'bart'));
    expect([res.status, res.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    const list = await listUsers('?role=teacher', alice);
    expect([list.status, list.body.code]).toEqual([403, 'ROLE_REQUIRED']);
  });

  it('a record from before v1.1 (no login) is found by name and answers login null', async () => {
    await users().updateOne({ _id: 'bart' }, { $unset: { login: '', loginKey: '' } });
    expect((await search('bart')).body).toEqual([{ id: 'bart', name: 'Bart Student', login: null }]);
  });

  it('UsersPublicApi.profiles: name, login and student (the searchStudents population); unknown left out (CRS-015)', async () => {
    const profiles = await app
      .get(UsersPublicApi)
      .profiles(['bart', 'erik', 'dana', 'alice', 'carol', 'nobody', 'bart']);
    expect([...profiles].sort()).toEqual([
      ['alice', { name: 'Alice Nováková', login: 'alice', student: false }],
      ['bart', { name: 'Bart Student', login: 'bart', student: true }],
      ['carol', { name: 'Carol Správcová', login: null, student: false }],
      ['dana', { name: 'Dana Barová', login: 'dana', student: false }],
      ['erik', { name: 'Erik Šťastný', login: 'erik.s', student: true }],
    ]);
    expect(await app.get(UsersPublicApi).profiles([])).toEqual(new Map());
  });
});

describe('users: searchStudents, every matrix cell over HTTP (generated)', () => {
  const cases = cellCases(matrix, 'searchStudents');

  it('covers every role of user.read-students', () => {
    expect(new Set(cases.map((c) => c.role))).toEqual(new Set(['student', 'teacher', 'admin']));
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const res = await http()
      .get('/api/users/students?q=abc')
      .set(await bearer(`${c.role}-sub`, [c.role]));
    if (c.expected.allowed) {
      expect(res.status).toBe(200);
      return;
    }
    expect(res.status).toBe(c.expected.status);
    const gate = requiredRoles(matrix, 'searchStudents');
    expect(res.body.code).toBe(gate.includes(c.role) ? 'NOT_PERMITTED' : 'ROLE_REQUIRED');
  });

  it('anonymous → 401', async () => {
    expect((await http().get('/api/users/students?q=abc')).status).toBe(401);
  });
});

// ------------------------------------------------------------------------------- searchTeachers (Po v1, PV-3)

describe('CRS-024: searchTeachers – teachers to add as course co-owners (Q15, R86, S7)', () => {
  const teacher =
    (sub: string, name: string, login: string, roles = ['teacher']) =>
    () =>
      bearer(sub, roles, { name, preferred_username: login });
  const search = async (q: string, who = alice, extra = '') =>
    http()
      .get(`/api/users/teachers?q=${encodeURIComponent(q)}${extra}`)
      .set(await who());

  beforeEach(async () => {
    await signIn(teacher('dana', 'Dana Barová', 'dana'));
    await signIn(teacher('tom', 'Tomáš Šťastný', 'tom.s', ['student', 'teacher']));
    await signIn(bart);
    await signIn(carol);
    await signIn(alice);
  });

  it('CRS-024: alice q=bar → [{id: dana, name, login}] only (id, name, login; no roles, lastSeen, email)', async () => {
    const res = await search('bar');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: 'dana', name: 'Dana Barová', login: 'dana' }]);
    expectShape('users.yaml#/paths/~1users~1teachers/get/responses/200/content/application~1json/schema', res.body);
  });

  it('CRS-024: only users whose last token had teacher – a student (bart) and an admin without teacher (carol) never', async () => {
    expect((await search('bart')).body).toEqual([]);
    expect((await search('carol')).body).toEqual([]);
    expect((await search('STASTN')).body).toEqual([{ id: 'tom', name: 'Tomáš Šťastný', login: 'tom.s' }]);
    expect((await search('m.s', carol)).body.map((u: { id: string }) => u.id)).toEqual(['tom']);
    expect((await search('.*.')).body).toEqual([]);
  });

  it('CRS-024: q shorter than 3 characters after trimming → 400 naming q; at most 20, size ≤ 20', async () => {
    for (const q of ['da', '  da ', '', '\u0301\u0301\u0301']) {
      const res = await search(q);
      expect([res.status, res.body.code, res.body.errors?.[0]?.parameter], JSON.stringify(q)).toEqual([
        400,
        'REQUEST_INVALID',
        'q',
      ]);
    }
    for (let i = 0; i < 22; i++) {
      const n = String(i).padStart(2, '0');
      await signIn(teacher(`t-${n}`, `Teacher ${n}`, `teach${n}`));
    }
    const res = await search('teacher');
    expect(res.body).toHaveLength(20);
    expect(res.body[0]).toEqual({ id: 't-00', name: 'Teacher 00', login: 'teach00' });
    expect((await search('teacher', alice, '&size=3')).body).toHaveLength(3);
    expect((await search('teacher', alice, '&size=21')).status).toBe(400);
  });

  it('CRS-024: a student may not search teachers (403 ROLE_REQUIRED)', async () => {
    const res = await search('dana', bart);
    expect([res.status, res.body.code]).toEqual([403, 'ROLE_REQUIRED']);
  });
});

describe('users: searchTeachers, every matrix cell over HTTP (generated)', () => {
  const cases = cellCases(matrix, 'searchTeachers');

  it('covers every role of user.search-teachers', () => {
    expect(new Set(cases.map((c) => c.role))).toEqual(new Set(['student', 'teacher', 'admin']));
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const res = await http()
      .get('/api/users/teachers?q=abc')
      .set(await bearer(`${c.role}-sub`, [c.role]));
    if (c.expected.allowed) {
      expect(res.status).toBe(200);
      return;
    }
    expect(res.status).toBe(c.expected.status);
    const gate = requiredRoles(matrix, 'searchTeachers');
    expect(res.body.code).toBe(gate.includes(c.role) ? 'NOT_PERMITTED' : 'ROLE_REQUIRED');
  });

  it('anonymous → 401', async () => {
    expect((await http().get('/api/users/teachers?q=abc')).status).toBe(401);
  });
});

// ------------------------------------------------------------------------------------- matrix cells (generated)

describe('users: every matrix cell over HTTP (generated)', () => {
  const cases = cellCases(matrix, 'listUsers');

  it('covers every role of user.read-teachers', () => {
    expect(new Set(cases.map((c) => c.role))).toEqual(new Set(['student', 'teacher', 'admin']));
  });

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const res = await http()
      .get('/api/users?role=teacher')
      .set(await bearer(`${c.role}-sub`, [c.role]));
    if (c.expected.allowed) {
      expect(res.status).toBe(200);
      return;
    }
    expect(res.status).toBe(c.expected.status);
    const gate = requiredRoles(matrix, 'listUsers');
    expect(res.body.code).toBe(gate.includes(c.role) ? 'NOT_PERMITTED' : 'ROLE_REQUIRED');
  });
});

// ------------------------------------------------------------------------------------------------ index migration

describe('index migration of the users collection', () => {
  it('creates roles_nameKey, and a second run applies nothing', async () => {
    const db = await testDatabase(inject('mongoUrl'));
    try {
      expect(await runMigrations({ url: db.url })).toContain('20261129000300-users-indexes.cjs');
      expect((await db.db.collection(USERS_COLLECTION).indexes()).map((i) => i.name)).toContain('roles_nameKey');
      expect(await runMigrations({ url: db.url })).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
