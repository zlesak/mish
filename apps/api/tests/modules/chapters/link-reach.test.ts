import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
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
import { GROUP_GUARDS_COLLECTION } from '../../../src/modules/chapters/chapter';
import { ChaptersModule } from '../../../src/modules/chapters/index';
import { ChapterTextSearch } from '../../../src/modules/chapters/ports';

// CH-070: which linked chapters some readers may not open (getChapterLinkReach), against the real `courses` module.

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
/** A published chapter of `who` with the given access, each target with an optional interval. */
async function published(who: Who, ...grants: { target: unknown; validFrom?: string; validTo?: string }[]) {
  const id = await draft('Cíl', who);
  expect((await publish(id, {}, who)).status).toBe(200);
  for (const grant of grants)
    expect((await call('post', `/api/chapters/${id}/access-grants`, who, grant)).status).toBe(201);
  return id;
}
const everyone = { target: { type: 'all-authenticated' } };
const toGroup = (groupId: string) => ({ target: { type: 'group', groupId } });

async function restricted(ids: string[], readers: string, who: Who = alice) {
  const res = await call(
    'get',
    `/api/chapters/link-reach?${ids.map((id) => `chapterId=${id}&`).join('')}${readers}`,
    who,
  );
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  expect(Object.keys(res.body)).toEqual(['restrictedChapterIds']);
  return res.body.restrictedChapterIds as string[];
}

describe('CH-070: linked chapters that some readers may not open', () => {
  it('CH-070: a chapter open to all, now or from later, covers everybody; without access or no more, nobody', async () => {
    const open = await published(dana, everyone);
    const none = await published(dana);
    const later = await published(dana, { ...everyone, validFrom: '2099-01-01T00:00:00.000Z' });
    const over = await published(dana, { ...everyone, validTo: '2020-01-01T00:00:00.000Z' });
    const ids = [over, open, none, later];
    for (const readers of ['everybody=true', 'students=true', `groupId=${await createGroup()}`])
      expect(await restricted(ids, readers)).toEqual([over, none]);
  });

  it('CH-070: two chapters prepared for the same group from a later day are silent', async () => {
    const groupId = await createGroup();
    const grant = { ...toGroup(groupId), validFrom: '2099-01-01T00:00:00.000Z' };
    await published(alice, grant);
    expect(await restricted([await published(alice, grant)], `groupId=${groupId}`)).toEqual([]);
  });

  it("CH-070: in the caller's own chapter another teacher's group covers itself, in hers nobody's", async () => {
    const theirs = await createGroup('Cizí', dana);
    const mine = await published(alice);
    expect((await call('post', `/api/chapters/${mine}/access-grants`, carol, toGroup(theirs))).status).toBe(201);
    const hers = await published(dana, toGroup(theirs));
    expect(await restricted([mine, hers], `groupId=${theirs}`)).toEqual([hers]);
  });

  it('CH-070: a group covers itself only; single students and everybody need "all signed-in"', async () => {
    const mine = await createGroup('A');
    const other = await createGroup('B');
    const id = await published(alice, toGroup(mine), { target: { type: 'user', userId: 'bart' } });
    expect(await restricted([id], `groupId=${mine}`)).toEqual([]);
    expect(await restricted([id], `groupId=${mine}&groupId=${other}`)).toEqual([id]);
    expect(await restricted([id], 'students=true')).toEqual([id]);
    expect(await restricted([id], 'everybody=true')).toEqual([id]);
  });

  it('CH-070: a group of another teacher is never covered, so asking tells nothing about it; the admin sees every group', async () => {
    const theirs = await createGroup('Cizí', dana);
    const id = await published(dana, toGroup(theirs));
    const without = await published(dana);
    expect(await restricted([id, without], `groupId=${theirs}`)).toEqual([id, without]);
    // The same answer as for a group that does not exist.
    expect(await restricted([id, without], 'groupId=0123456789abcdef01234567')).toEqual([id, without]);
    expect(await restricted([id, without], `groupId=${theirs}`, carol)).toEqual([without]);
  });

  it('CH-070: drafts, unknown ids and a question without readers are not answered; a student may not ask', async () => {
    const hidden = await draft('Koncept', dana);
    const none = await published(dana);
    expect(await restricted([hidden, '0123456789abcdef01234567', none], 'everybody=true')).toEqual([none]);
    expect(await restricted([none], '')).toEqual([]);
    expect((await call('get', `/api/chapters/link-reach?chapterId=${none}&everybody=true`, bart)).status).toBe(403);
    const many = Array.from({ length: 26 }, (_, i) => `chapterId=c${i}`).join('&');
    expect((await call('get', `/api/chapters/link-reach?${many}`, alice)).status).toBe(400);
  });
});
