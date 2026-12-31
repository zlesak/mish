import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ObjectId, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { KIT_MONGO, loadMatrix, OUTBOX_COLLECTION, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsPublicApi, type ModelAreas, type PublishedModelRef } from '../../../src/modules/models';
import { areaIdOf, modelAreas } from '../../shared/areas.fixture';
import { CHAPTERS_COLLECTION, type ChapterDocument } from '../../../src/modules/chapters/chapter';
import { CHAPTER_ISSUE_MODELS_COLLECTION } from '../../../src/modules/chapters/chapter-issues';
import { ChapterIssuesConsumer } from '../../../src/modules/chapters/chapter-issues.consumer';
import { ChaptersModule } from '../../../src/modules/chapters/index';
import { ChapterTextSearch, OwnerDirectory } from '../../../src/modules/chapters/ports';

// CH-050 to CH-052 (#615): the main area of a subchapter (`mainAreas`) over the API, on a Testcontainers Mongo replica
// set: stored and returned, checked on save and publish, counted by `issueCount`, dropped by a restore.

const models = new Map<string, { published: boolean; areas: ModelAreas }>();
const fakeModels: ModelsPublicApi = {
  getModelForQuiz: async () => null,
  getPublishedModels: async (ids) => {
    const out: PublishedModelRef[] = [];
    for (const id of new Set(ids)) if (models.get(id)?.published) out.push({ id, name: id, version: 1 });
    return out;
  },
  getAreas: async (id) => models.get(id)?.areas ?? null,
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async (ids) => new Map(ids.flatMap((id) => (models.has(id) ? [[id, id] as const] : []))),
};

@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
  exports: [ChapterTextSearch],
})
class NoTextSearchModule {}

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix: loadMatrix(),
        logger: captureLogger().logger,
        keys: issuer.keys,
      }),
      NoTextSearchModule,
      FlagsModule.forRoot(defaultFlagValues()),
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModels)
    .overrideProvider(OwnerDirectory)
    .useValue({
      isTeacher: async () => true,
      displayNames: async () => new Map(),
      profiles: async () => new Map(),
    } satisfies OwnerDirectory)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  models.clear();
  models.set('m-pub', { published: true, areas: modelAreas({ t1: ['#ff0000', '#00ff00'] }) });
  models.set('m-other', { published: true, areas: modelAreas({ t1: ['#0000ff'] }) });
  for (const c of [CHAPTERS_COLLECTION, CHAPTER_ISSUE_MODELS_COLLECTION, OUTBOX_COLLECTION, 'kit_idempotency'])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
type Who = () => Promise<Record<string, string>>;
const alice: Who = () => auth('alice', ['teacher']);
const chapters = () => t.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);

const area = (color: string, headingBlockId: string | null) => ({
  headingBlockId,
  textureId: 't1',
  areaId: areaIdOf(color),
});
const block = (id: string, type: string, data: Record<string, unknown>) => ({ id, type, data });
const content = (...headings: string[]) => ({
  blocks: [
    block('p0', 'paragraph', { text: 'Úvod.' }),
    ...headings.flatMap((id) => [
      block(id, 'header', { text: id, level: 1 }),
      block(`${id}-p`, 'paragraph', { text: 'Text.' }),
    ]),
  ],
});
/** Two subchapters: h1 shows the default m-pub, h2 its own m-other. */
const input = (over: Record<string, unknown> = {}) => ({
  name: 'Lebka',
  description: null,
  content: content('h1', 'h2'),
  mainModelId: 'm-pub',
  subchapterModels: [{ headingBlockId: 'h2', modelId: 'm-other' }],
  ...over,
});
const all = [area('#ff0000', null), area('#00ff00', 'h1'), area('#0000ff', 'h2')];

const post = async (body: object) =>
  http()
    .post('/api/chapters')
    .set(await alice())
    .send(body);
const get = async (id: string) =>
  http()
    .get(`/api/chapters/${id}`)
    .set(await alice());
const put = async (id: string, body: object) =>
  http()
    .put(`/api/chapters/${id}`)
    .set(await alice())
    .send(body);
async function create(over: Record<string, unknown> = {}) {
  const res = await post(input(over));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
const issueCount = async (id: string) => (await chapters().findOne({ _id: id }))?.issueCount;

/** m-pub replaced without the area of `color` (R88), and ModelChanged delivered as the relay delivers it. */
async function removeArea(color: string) {
  models.get('m-pub')!.areas = { t1: models.get('m-pub')!.areas['t1']!.filter((a) => a.color !== color) };
  const session = app.get<MongoClient>(KIT_MONGO).startSession();
  try {
    await session.withTransaction(() =>
      app.get(ChapterIssuesConsumer).handle(
        {
          eventId: new ObjectId().toHexString(),
          type: 'ModelChanged',
          version: 1,
          aggregate: { type: 'model', id: 'm-pub' },
          data: { modelId: 'm-pub', name: 'Lebka', state: 'published', version: 2, ownerId: 'alice' },
        } as never,
        session,
      ),
    );
  } finally {
    await session.endSession();
  }
}

describe('mainAreas of a chapter (CH-050)', () => {
  it('stored and returned by the detail; left out of a request = none', async () => {
    const id = await create({ mainAreas: all });
    expect((await get(id)).body.mainAreas).toEqual(all);
    const res = await put(id, { ...input(), version: 1 });
    expect([res.status, res.body.mainAreas]).toEqual([200, []]);
  });

  it('a stored chapter without the field reads as an empty list', async () => {
    const id = await create();
    await chapters().updateOne({ _id: id }, { $unset: { mainAreas: '' } });
    expect((await get(id)).body.mainAreas).toEqual([]);
  });

  it('the heading exists and is used once; the introduction once', async () => {
    const res = await post(
      input({
        mainAreas: [
          area('#ff0000', 'p0'),
          area('#ff0000', 'h1'),
          area('#ff0000', 'h1'),
          area('#ff0000', null),
          area('#ff0000', null),
        ],
      }),
    );
    expect([res.status, res.body.errors]).toEqual([
      422,
      [
        { pointer: '/mainAreas/0/headingBlockId', code: 'SUBCHAPTER_HEADING_INVALID' },
        { pointer: '/mainAreas/2/headingBlockId', code: 'SUBCHAPTER_HEADING_DUPLICATE' },
        { pointer: '/mainAreas/4/headingBlockId', code: 'SUBCHAPTER_HEADING_DUPLICATE' },
      ],
    ]);
  });

  it('an area outside the shown model is refused at its entry', async () => {
    const res = await post(input({ mainAreas: [area('#ff0000', null), area('#ff0000', 'h2')] }));
    expect(res.status).toBe(422);
    expect(res.body.errors).toMatchObject([{ pointer: '/mainAreas/1', code: 'MAIN_AREA_MISSING' }]);
  });
});

describe('a main area lost by a replaced model (CH-051)', () => {
  it('counts into issueCount, blocks publishing and the next save', async () => {
    const id = await create({ mainAreas: all });
    expect(await issueCount(id)).toBe(0);
    await removeArea('#00ff00');
    expect(await issueCount(id)).toBe(1);
    const published = await http()
      .post(`/api/chapters/${id}/publish`)
      .set(await alice())
      .send({ version: 1 });
    expect(published.status).toBe(422);
    expect(published.body.errors).toMatchObject([{ pointer: '/mainAreas/1', code: 'MAIN_AREA_MISSING' }]);
    expect((await put(id, { ...input({ mainAreas: all }), version: 1 })).status).toBe(422);
  });
});

describe('restoring a version (CH-052)', () => {
  const restore = async (id: string, number: number, version: number) =>
    http()
      .post(`/api/chapters/${id}/versions/${number}/restore?version=${version}`)
      .set(await alice());

  it('keeps the areas whose heading the version has and drops the others', async () => {
    const id = await create({ content: content('h1'), subchapterModels: [] });
    const kept = [area('#ff0000', null), area('#00ff00', 'h1')];
    const res = await put(id, {
      ...input({ mainAreas: [...kept, area('#0000ff', 'h2')] }),
      version: 1,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const restored = await restore(id, 1, 2);
    expect([restored.status, restored.body.mainAreas]).toEqual([200, kept]);
  });

  it('drops an area the model no longer has and goes through', async () => {
    const id = await create({ mainAreas: all });
    expect((await put(id, { ...input({ mainAreas: all, name: 'Nová' }), version: 1 })).status).toBe(200);
    await removeArea('#00ff00');
    const restored = await restore(id, 1, 2);
    expect([restored.status, restored.body.mainAreas], JSON.stringify(restored.body)).toEqual([200, [all[0], all[2]]]);
    expect(await issueCount(id)).toBe(0);
  });
});

describe('restore and the models it reads (CH-052)', () => {
  const restore = async (id: string) =>
    http()
      .post(`/api/chapters/${id}/versions/1/restore?version=2`)
      .set(await alice());

  it('heading ids that are names of object members keep their area', async () => {
    const headings = ['constructor', '__proto__', 'toString'];
    const mainAreas = headings.map((id) => area('#00ff00', id));
    const id = await create({ content: content(...headings), subchapterModels: [], mainAreas });
    const changed = input({ content: content(...headings), subchapterModels: [], mainAreas, name: 'Nová' });
    expect((await put(id, { ...changed, version: 1 })).status).toBe(200);
    const res = await restore(id);
    expect([res.status, res.body.mainAreas]).toEqual([200, mainAreas]);
  });

  it.each([
    ['without main areas', []],
    ['with a main area in each subchapter', ['s1', 's2', 's3', 's4', 's5', 's6']],
  ])('%s: each model is read once per step, not once per subchapter', async (_name, placed) => {
    const headings = ['s1', 's2', 's3', 's4', 's5', 's6'];
    const over = {
      content: content(...headings),
      subchapterModels: headings.map((headingBlockId) => ({ headingBlockId, modelId: 'm-other' })),
      mainAreas: placed.map((heading) => area('#0000ff', heading)),
    };
    const id = await create(over);
    expect((await put(id, { ...input({ ...over, name: 'Nová' }), version: 1 })).status).toBe(200);
    const read = vi.spyOn(fakeModels, 'getAreas');
    expect((await restore(id)).status).toBe(200);
    // The filter of the restore, the save's validation and its issue count: at most one read each.
    for (const model of ['m-pub', 'm-other'])
      expect(read.mock.calls.filter(([asked]) => asked === model).length, model).toBeLessThanOrEqual(3);
    read.mockRestore();
  });
});
