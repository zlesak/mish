import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { ObjectId, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import { MalformedEventError, KIT_MONGO, loadMatrix, OUTBOX_COLLECTION, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsPublicApi, type ModelAreas, type PublishedModelRef } from '../../../src/modules/models';
import { gateAreas, settledWithin } from '../../shared/areas-gate.fixture';
import { areaIdOf, modelAreas } from '../../shared/areas.fixture';
import { CHAPTERS_COLLECTION, type ChapterDocument } from '../../../src/modules/chapters/chapter';
import { CHAPTER_ISSUE_MODELS_COLLECTION } from '../../../src/modules/chapters/chapter-issues';
import { ChapterIssuesConsumer } from '../../../src/modules/chapters/chapter-issues.consumer';
import { ChaptersModule } from '../../../src/modules/chapters/index';
import { ChapterTextSearch, OwnerDirectory } from '../../../src/modules/chapters/ports';

// CH-039 (PV-8, #233, ADR 0009 R88): the stored `issueCount` of chapters (broken links to a model area) and
// `listChapters?hasIssues=true` over it, on a Testcontainers Mongo replica set. The model-event consumer is called as
// the relay calls it (its own transaction); the full chain through the real `models` and the outbox is in
// quizzes/quizzes-models.test.ts ("a removed area → both issueCount 1").

const repoRoot = path.resolve(__dirname, '../../../../..');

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
const dana: Who = () => auth('dana', ['teacher']);
const bart: Who = () => auth('bart', ['student']);
const carol: Who = () => auth('carol', ['admin']);
const chapters = () => t.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);

const link = (color: string, modelId = 'm-pub') =>
  `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="t1" data-area-id="${areaIdOf(color)}">lebka</mark>`;
const para = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
/** A chapter over m-pub with one link to each colour given. */
const input = (colors: string[], over: Record<string, unknown> = {}) => ({
  name: 'Lebka',
  description: null,
  content: { blocks: [para('p1', `Text ${colors.map((c) => link(c)).join(' ')}.`)] },
  mainModelId: 'm-pub',
  subchapterModels: [],
  ...over,
});
async function createChapter(colors: string[], who: Who = alice, over: Record<string, unknown> = {}) {
  const res = await http()
    .post('/api/chapters')
    .set(await who())
    .send(input(colors, over));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
const stored = async (id: string) => (await chapters().findOne({ _id: id }))?.issueCount;

/** A model event as the relay hands it to the consumer (its own transaction; dedup by eventId is the relay's). */
async function modelEvent(type: string, modelId: string, version: number, data?: unknown) {
  const consumer = app.get(ChapterIssuesConsumer);
  const session = app.get<MongoClient>(KIT_MONGO).startSession();
  try {
    await session.withTransaction(() =>
      consumer.handle(
        {
          eventId: new ObjectId().toHexString(),
          type,
          version: 1,
          aggregate: { type: 'model', id: modelId },
          data: data === undefined ? { modelId, name: 'Lebka', state: 'published', version, ownerId: 'alice' } : data,
        } as never,
        session,
      ),
    );
  } finally {
    await session.endSession();
  }
}
/** Removes the area of `color` from m-pub (a replacement without it, R88) and delivers ModelChanged `version`. */
async function removeArea(color: string, version: number) {
  const left = models.get('m-pub')!.areas['t1']!.filter((a) => a.color !== color);
  models.get('m-pub')!.areas = { t1: left };
  await modelEvent('ModelChanged', 'm-pub', version);
}

const issues = async (who: Who, query = '') => {
  const res = await http()
    .get(`/api/chapters?hasIssues=true${query}`)
    .set(await who());
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { total: number; page: number; elements: { id: string; issueCount?: number }[] };
};

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'chapter.yaml']) {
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

describe('listChapters?hasIssues=true (CH-039, PV-8, #233)', () => {
  it('CH-039: a teacher gets her own chapters with a broken link and issueCount; a foreign one is not there', async () => {
    const own = await createChapter(['#00ff00', '#ff0000']);
    await createChapter(['#ff0000']);
    const foreign = await createChapter(['#00ff00'], dana);
    await removeArea('#00ff00', 2);
    const res = await issues(alice);
    expect(res).toMatchObject({ total: 1, page: 0 });
    expect(res.elements.map((e) => [e.id, e.issueCount])).toEqual([[own, 1]]);
    expectShape('chapter.yaml#/components/schemas/QuickChapterPage', res);
    // …the plain list still shows her the foreign chapter (Q10 A) and carries no issueCount.
    const plain = await http()
      .get('/api/chapters')
      .set(await alice());
    expect(plain.body.elements.map((e: { id: string }) => e.id)).toContain(foreign);
    for (const e of plain.body.elements) expect(e).not.toHaveProperty('issueCount');
    expect(JSON.stringify(res)).not.toMatch(/issueSync|courseSync|content/);
  });

  it('CH-039: the admin gets every broken chapter; a student an empty page (200), even of a published granted one', async () => {
    const own = await createChapter(['#00ff00']);
    const foreign = await createChapter(['#00ff00'], dana);
    // dana publishes hers (grant "all signed-in", CRS-013): bart can read it in the plain list.
    expect(
      (
        await http()
          .post(`/api/chapters/${foreign}/publish`)
          .set(await dana())
          .send({ version: 1, access: { audience: 'all-authenticated' } })
      ).status,
    ).toBe(200);
    await removeArea('#00ff00', 2);
    expect((await issues(carol)).elements.map((e) => e.id).sort()).toEqual([own, foreign].sort());
    const plain = await http()
      .get('/api/chapters')
      .set(await bart());
    expect(plain.body.elements.map((e: { id: string }) => e.id)).toEqual([foreign]);
    expect(await issues(bart)).toEqual({ total: 0, page: 0, elements: [] });
  });

  it('CH-039, #374: hasIssues stays chapter.list-issues alone; the plain list of an admin owner stays as getChapter', async () => {
    // An admin without the teacher role who owns a draft (AUTH-006: a teacher who lost the role). chapter.list-issues
    // gives the admin every broken chapter, this one included; reading it (getChapter, the plain list) it does not give.
    const id = await createChapter(['#00ff00']);
    await chapters().updateOne({ _id: id }, { $set: { ownerId: 'carol' } });
    await removeArea('#00ff00', 2);
    expect((await issues(carol)).elements.map((e) => e.id)).toEqual([id]);
    expect(
      (
        await http()
          .get(`/api/chapters/${id}`)
          .set(await carol())
      ).status,
    ).not.toBe(200);
    const plain = await http()
      .get('/api/chapters')
      .set(await carol());
    expect(plain.status).toBe(200);
    expect(plain.body.elements.map((e: { id: string }) => e.id)).not.toContain(id);
  });

  it('CH-039: the count is stored – a removed area shows only after ModelChanged, a fixed model clears it', async () => {
    const id = await createChapter(['#00ff00', '#00ff00', '#ff0000']);
    expect(await stored(id)).toBe(0);
    models.get('m-pub')!.areas = modelAreas({ t1: ['#ff0000'] });
    expect((await issues(alice)).total).toBe(0);
    await modelEvent('ModelChanged', 'm-pub', 2);
    expect(await stored(id)).toBe(2);
    expect((await issues(alice)).elements).toEqual([expect.objectContaining({ id, issueCount: 2 })]);
    models.get('m-pub')!.areas = modelAreas({ t1: ['#ff0000', '#00ff00'] });
    await modelEvent('ModelChanged', 'm-pub', 3);
    expect(await stored(id)).toBe(0);
    // A recomputation is no edit of the chapter (CH-023): its version stays.
    expect((await chapters().findOne({ _id: id }))?.version).toBe(1);
  });

  it('CH-039: a deleted model (ModelDeleted) leaves every link to it broken; publication is not a problem', async () => {
    const id = await createChapter(['#00ff00', '#ff0000']);
    models.get('m-pub')!.published = false;
    // Publication is not heard: the relay never hands it to this consumer.
    expect(app.get(ChapterIssuesConsumer).types).not.toContain('ModelUnpublished');
    models.delete('m-pub');
    await modelEvent('ModelDeleted', 'm-pub', 3);
    expect(await stored(id)).toBe(2);
  });

  it('CH-039: ordered by the model version – an older or repeated event changes nothing, other models are not touched', async () => {
    const id = await createChapter(['#00ff00']);
    const other = await createChapter([], alice, {
      content: { blocks: [para('p1', `Jinde ${link('#0000ff', 'm-other')}.`)] },
      mainModelId: 'm-other',
    });
    await removeArea('#00ff00', 5);
    expect(await stored(id)).toBe(1);
    const sync = (await chapters().findOne({ _id: id }))?.issueSync;
    models.get('m-pub')!.areas = modelAreas({ t1: ['#ff0000', '#00ff00'] });
    await modelEvent('ModelChanged', 'm-pub', 4);
    await modelEvent('ModelChanged', 'm-pub', 5);
    expect(await stored(id)).toBe(1);
    expect((await chapters().findOne({ _id: id }))?.issueSync).toBe(sync);
    await modelEvent('ModelChanged', 'm-pub', 6);
    expect(await stored(id)).toBe(0);
    expect((await chapters().findOne({ _id: other }))?.issueSync).toBeUndefined();
  });

  it('CH-039: a malformed event is refused, nothing is written', async () => {
    const id = await createChapter(['#00ff00']);
    models.get('m-pub')!.areas = modelAreas({ t1: ['#ff0000'] });
    for (const data of [{ modelId: 'm-pub' }, { modelId: '', version: 2 }, { modelId: 'm-pub', version: 1.5 }, null])
      await expect(modelEvent('ModelChanged', 'm-pub', 2, data)).rejects.toBeInstanceOf(MalformedEventError);
    expect(await stored(id)).toBe(0);
    // The chapter's own write touched the guard (no version); no event applied one.
    expect(await t.db.collection(CHAPTER_ISSUE_MODELS_COLLECTION).countDocuments({ version: { $exists: true } })).toBe(
      0,
    );
  });

  it('CH-039: the chapter’s own write recomputes – removing the broken link clears the count at once', async () => {
    const id = await createChapter(['#00ff00', '#ff0000']);
    await removeArea('#00ff00', 2);
    expect(await stored(id)).toBe(1);
    const fixed = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input(['#ff0000']), version: 1 });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(await stored(id)).toBe(0);
    expect((await issues(alice)).total).toBe(0);
  });

  it('CH-039: real paging and total over the projection, the other filters still apply, no call to models', async () => {
    for (let i = 0; i < 25; i++)
      await createChapter(['#00ff00'], alice, { name: `Kapitola ${String(i).padStart(2, '0')}` });
    await createChapter(['#ff0000'], alice, { name: 'Zdravá' });
    await removeArea('#00ff00', 2);
    const spy = vi.spyOn(fakeModels, 'getAreas');
    const first = await issues(alice, '&size=10&sortBy=name&sortDir=asc');
    expect([first.total, first.elements.length]).toEqual([25, 10]);
    const third = await issues(alice, '&size=10&page=2&sortBy=name&sortDir=asc');
    expect(third.elements.map((e) => e.id)).toHaveLength(5);
    expect((await issues(alice, '&name=Kapitola 07')).total).toBe(1);
    expect((await issues(alice, '&state=published')).total).toBe(0);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('CH-039: hasIssues=false is the plain list; any other value is 400 REQUEST_INVALID naming the parameter', async () => {
    const id = await createChapter(['#ff0000']);
    const plain = await http()
      .get('/api/chapters?hasIssues=false')
      .set(await alice());
    expect(plain.body.elements.map((e: { id: string }) => e.id)).toEqual([id]);
    const bad = await http()
      .get('/api/chapters?hasIssues=1')
      .set(await alice());
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ parameter: 'hasIssues' }] });
  });
});

describe('own write vs model event, concurrently (CH-039, DEVCR-PV-8 MAJOR-1)', () => {
  // The write read the areas before the model changed, and the consumer of that change runs while the write's
  // transaction is still open; the write touches the per-model guard first, so one of them conflicts and retries.
  async function race(write: () => Promise<string>) {
    const gate = gateAreas(fakeModels, 'storeChapterIssues');
    try {
      const pending = write();
      await gate.reached;
      models.get('m-pub')!.areas = modelAreas({ t1: ['#ff0000'] });
      const event = modelEvent('ModelChanged', 'm-pub', 2);
      await settledWithin(event, 1500);
      gate.release();
      const id = await pending;
      await event;
      expect(await stored(id)).toBe(1);
      expect((await issues(alice)).total).toBe(1);
    } finally {
      gate.restore();
    }
  }

  it('a chapter created with a link to the model while its ModelChanged is consumed is counted', async () => {
    await race(() => createChapter(['#00ff00', '#ff0000']));
  });

  it('a chapter updated to link the model while its ModelChanged is consumed is counted', async () => {
    const id = await createChapter([], alice, {
      mainModelId: 'm-other',
      content: { blocks: [para('p1', 'Bez odkazu.')] },
    });
    expect(await stored(id)).toBe(0);
    await race(async () => {
      const res = await http()
        .put(`/api/chapters/${id}`)
        .set(await alice())
        .send({ ...input(['#00ff00']), version: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return id;
    });
  });

  it('the write leaves the guard of every model it uses touched, without a version (the consumer still applies)', async () => {
    await createChapter(['#00ff00']);
    const guards = await t.db.collection(CHAPTER_ISSUE_MODELS_COLLECTION).find().toArray();
    expect(guards.map((g) => g._id)).toEqual(['m-pub']);
    expect(guards[0]!['version']).toBeUndefined();
    await removeArea('#00ff00', 2);
    expect(
      (await t.db.collection(CHAPTER_ISSUE_MODELS_COLLECTION).findOne({ _id: 'm-pub' as never }))?.['version'],
    ).toBe(2);
  });
});

describe('index migration of the issue projections (PV-8)', () => {
  it('creates the partial indexes of issueCount > 0 for quizzes and chapters; a second run applies nothing', async () => {
    const db = await testDatabase(inject('mongoUrl'));
    try {
      const applied = await runMigrations({ url: db.url });
      expect(applied).toContain('20261216000000-issue-count-indexes.cjs');
      for (const c of ['quizzes_quizzes', CHAPTERS_COLLECTION]) {
        const indexes = await db.db.collection(c).indexes();
        for (const name of ['issues_ownerId_updated', 'issues_updated']) {
          const index = indexes.find((i) => i.name === name);
          expect(index?.partialFilterExpression, `${c} ${name}`).toEqual({ issueCount: { $gt: 0 } });
        }
      }
      expect(await runMigrations({ url: db.url })).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
