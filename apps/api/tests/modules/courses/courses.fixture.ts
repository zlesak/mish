// Shared harness of the course integration tests (PV-3): the app's composition of users, courses and chapters on a
// Testcontainers Mongo replica set with the real guard, matrix and outbox relay (driven by hand: `deliver`), the content
// search faked (its index is another module's projection). Personas as in PLAN-PV1: alice and dana (teachers), carol
// (admin without teacher, D2), bart and erik (students).
import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Global, Module, type INestApplication, type Type } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { expect } from 'vitest';
import { parse } from 'yaml';
import {
  loadMatrix,
  OutboxRelay,
  ServiceKitModule,
  type AppConfig,
  type Logger,
  type ServiceKitOptions,
} from '@mish/service-kit';
import type { Db } from 'mongodb';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { ChaptersModule, ChapterTextSearch } from '../../../src/modules/chapters';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsPublicApi, type PublishedModelRef } from '../../../src/modules/models';
import { UsersModule } from '../../../src/modules/users';
import { CoursesModule } from '../../../src/modules/courses/index';

export const repoRoot = path.resolve(__dirname, '../../../../..');
export const matrix = loadMatrix();

@Global()
@Module({
  providers: [
    { provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } satisfies ChapterTextSearch },
  ],
  exports: [ChapterTextSearch],
})
class FakeTextSearchModule {}

/** The kit's test helpers, handed in by the test file (they may be imported only in *.test.ts). */
export interface TestKit {
  readonly testDatabase: (url: string) => Promise<{ url: string; db: Db; close: () => Promise<void> }>;
  readonly createTestIssuer: () => Promise<{
    keys: ServiceKitOptions['keys'];
    token: (claims: { sub: string; roles: string[]; claims?: Record<string, unknown> }) => Promise<string>;
  }>;
  readonly testConfig: (env: Record<string, string>) => AppConfig;
}

export interface Harness {
  readonly t: Awaited<ReturnType<TestKit['testDatabase']>>;
  readonly app: INestApplication;
  readonly issuer: Awaited<ReturnType<TestKit['createTestIssuer']>>;
}

export async function startHarness(
  mongoUrl: string,
  logger: Logger,
  kit: TestKit,
  /** Modules of the app a test needs on top of users, courses and chapters. */
  more: readonly Type[] = [],
): Promise<Harness> {
  const t = await kit.testDatabase(mongoUrl);
  await runMigrations({ url: t.url });
  const issuer = await kit.createTestIssuer();
  const testConfig = kit.testConfig;
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger,
        keys: issuer.keys,
      }),
      FakeTextSearchModule,
      FlagsModule.forRoot(defaultFlagValues()),
      UsersModule,
      CoursesModule,
      ChaptersModule,
      ...more,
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
  const app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
  return { t, app, issuer };
}

export const COLLECTIONS = [
  'courses_courses',
  'courses_course_owners',
  'courses_groups',
  'courses_group_owners',
  'chapters',
  'chapters_courses',
  'chapters_groups',
  'kit_outbox',
  'kit_consumed',
  'kit_idempotency',
];

export type Who = () => Promise<Record<string, string>>;

/** HTTP helpers bound to one harness. */
export function client(h: Harness) {
  const http = () => request(h.app.getHttpServer());
  const bearer =
    (sub: string, roles: string[], claims: Record<string, unknown> = {}): Who =>
    async () => ({ Authorization: `Bearer ${await h.issuer.token({ sub, roles, claims })}` });
  const call = async (method: 'get' | 'post' | 'put' | 'delete', url: string, who: Who, body?: unknown) => {
    const server = http();
    const route = { get: server.get, post: server.post, put: server.put, delete: server.delete }[method].bind(server);
    const req = route(url).set(await who());
    return body === undefined ? req : req.send(body as object);
  };
  const personas = {
    alice: bearer('alice', ['teacher'], { name: 'Alice Nováková', preferred_username: 'alice' }),
    dana: bearer('dana', ['teacher'], { name: 'Dana Učitelka', preferred_username: 'dana' }),
    carol: bearer('carol', ['admin'], { name: 'Carol Správkyně', preferred_username: 'carol' }),
    ota: bearer('ota', ['admin'], { name: 'Ota Správce', preferred_username: 'ota' }),
    bart: bearer('bart', ['student'], { name: 'Bart Student', preferred_username: 'bart' }),
    erik: bearer('erik', ['student'], { name: 'Erik Student', preferred_username: 'erik' }),
  };
  /** Any authenticated request records the caller as a known user (R32). */
  const signIn = async (...who: Who[]) => {
    for (const w of who) expect((await call('get', '/api/chapters', w)).status).toBe(200);
  };
  /**
   * A chapter of `owner`. `access`: 'none' = published without any grant (the "all signed-in" of publishing removed),
   * 'all' = published with it, 'draft' = never published.
   */
  const chapter = async (owner: Who, name: string, access: 'none' | 'all' | 'draft' = 'none'): Promise<string> => {
    const created = await call('post', '/api/chapters', owner, {
      name,
      description: null,
      content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
      mainModelId: 'm-1',
      subchapterModels: [],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id as string;
    if (access === 'draft') return id;
    expect(
      (
        await call('post', `/api/chapters/${id}/publish`, owner, {
          version: 1,
          access: { audience: 'all-authenticated' },
        })
      ).status,
    ).toBe(200);
    if (access === 'none') {
      const grants = await call('get', `/api/chapters/${id}/access-grants`, owner);
      for (const g of grants.body as { id: string }[])
        expect((await call('delete', `/api/chapters/${id}/access-grants/${g.id}`, owner)).status).toBe(204);
    }
    return id;
  };
  const course = async (owner: Who, name: string, chapterIds: string[], publish = true): Promise<string> => {
    const res = await call('post', '/api/courses', owner, { name, chapterIds });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.id as string;
    if (publish) {
      const put = await call('put', `/api/courses/${id}`, owner, { name, chapterIds, state: 'published', version: 1 });
      expect(put.status, JSON.stringify(put.body)).toBe(200);
    }
    return id;
  };
  const grant = async (courseId: string, who: Who, target: Record<string, unknown>): Promise<string> => {
    const res = await call('post', `/api/courses/${courseId}/access-grants`, who, { target });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.id as string;
  };
  const group = async (owner: Who, members: string[]): Promise<string> => {
    const res = await call('post', '/api/groups', owner, { name: 'Skupina' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const id = res.body.id as string;
    if (members.length > 0) {
      const add = await call('post', `/api/groups/${id}/members`, owner, { userIds: members });
      expect(add.status, JSON.stringify(add.body)).toBe(200);
    }
    return id;
  };
  /** Runs the outbox relay until nothing is due (the course consumer of `chapters`). */
  const deliver = () => h.app.get(OutboxRelay).drain();
  /** Inherited grants of a chapter, as `[courseGrantId, target type]`, sorted. */
  const inherited = async (chapterId: string) => {
    const doc = await h.t.db
      .collection<{ _id: string; accessGrants: { origin: { type: string; courseGrantId?: string } }[] }>('chapters')
      .findOne({ _id: chapterId });
    return (doc?.accessGrants ?? [])
      .filter((g) => g.origin.type === 'course')
      .map((g) => g.origin.courseGrantId)
      .sort();
  };
  const reads = async (who: Who, chapterId: string) => (await call('get', `/api/chapters/${chapterId}`, who)).status;
  /** The chapter's owner (or the admin) gives `userId` the right `share` (ADR 0010 R99, #393) or `edit` (#394). */
  const share = async (
    chapterId: string,
    who: Who,
    userId: string,
    right: 'share' | 'edit' = 'share',
  ): Promise<void> => {
    const res = await call('put', `/api/chapters/${chapterId}/collaborators/${userId}`, who, { right });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  /** Takes the right away again (204 also when `userId` had none). */
  const unshare = async (chapterId: string, who: Who, userId: string): Promise<void> => {
    expect((await call('delete', `/api/chapters/${chapterId}/collaborators/${userId}`, who)).status).toBe(204);
  };
  return {
    http,
    bearer,
    call,
    personas,
    signIn,
    chapter,
    course,
    grant,
    group,
    deliver,
    inherited,
    reads,
    share,
    unshare,
  };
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
export const expectShape = (ref: string, body: unknown) => {
  const validate = ajv.getSchema(`https://mish.test/api/${ref}`);
  if (validate === undefined) throw new Error(`no schema ${ref}`);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
};
