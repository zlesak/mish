import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ObjectId, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import {
  decide,
  DomainEventPublisher,
  KIT_MONGO,
  loadMatrix,
  OUTBOX_COLLECTION,
  ServiceKitModule,
  type Principal,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import {
  CHAPTER_NAMES_LIMIT,
  ChaptersModule,
  ChaptersPublicApi,
  ChapterTextSearch,
} from '../../../src/modules/chapters';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsModule, ModelsPublicApi } from '../../../src/modules/models';
import { QuizzesModule, QuizzesPublicApi } from '../../../src/modules/quizzes/index';
import { QUIZZES_COLLECTION } from '../../../src/modules/quizzes/quiz';

// Stage 3: quizzes with the REAL models and chapters modules and the outbox relay running. QuizModelsChanged and
// QuizDeleted reach the models usage projection (ADR 0006 extension of R27, MOD-010), getModelForQuiz gives files
// without CSV or names (R43, S3), ChapterDeleted detaches quizzes through the outbox (QZ-031), and the projection is
// checked against the primary data (R27 trigger, ADR 0005 "Zbývá").

const MODELS = 'models_models';

@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
  exports: [ChapterTextSearch],
})
class NoTextSearchModule {}

const matrix = loadMatrix();
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, OUTBOX_POLL_MS: '20', QUEUE_POLL_MS: '20' }),
        matrix,
        logger: captureLogger().logger,
        keys: issuer.keys,
      }),
      NoTextSearchModule,
      FlagsModule.forRoot(defaultFlagValues()),
      ModelsModule,
      ChaptersModule,
      QuizzesModule,
    ],
  }).compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  for (const c of [
    'chapters',
    QUIZZES_COLLECTION,
    'quizzes_chapters',
    MODELS,
    'models_usage',
    'models_usage_quizzes',
    OUTBOX_COLLECTION,
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const alice = () => auth('alice', ['teacher']);

/**
 * A processed model as `models` stores it: a texture with a CSV of two areas (names are canaries for S3), the converted
 * GLB as the viewer file. `legacyUsage` = the pre-M3 shape without `usage.quizzes`.
 */
async function seedModel(
  name: string,
  state: 'draft' | 'published',
  opts: { viewer?: boolean; legacyUsage?: boolean } = {},
): Promise<string> {
  const _id = new ObjectId();
  const now = new Date();
  await t.db.collection(MODELS).insertOne({
    _id,
    name,
    nameKey: name.toLowerCase(),
    description: null,
    studentDescription: null,
    state,
    processingState: 'ready',
    processingOperationId: null,
    creatorId: 'alice',
    creatorName: null,
    creatorNameKey: '',
    ownerId: 'alice',
    created: now,
    updated: now,
    version: 1,
    files: { id: 'file-root', name: 'lebka.obj', senseType: 'MODEL', relatedFiles: [] },
    fileIds: ['file-root', 'tex-main', 'tex-1'],
    viewerFileId: opts.viewer === false ? null : 'glb-1',
    mainTexture: {
      id: 'tex-main',
      name: 'Hlavní',
      textureFileId: 'tex-main',
      modelId: 'file-root',
      isPrimary: true,
      csvContent: null,
      areas: [],
    },
    otherTextures: [
      {
        id: 'tex-1',
        name: 'Kosti textura',
        textureFileId: 'tex-1',
        modelId: 'file-root',
        isPrimary: false,
        csvContent: '#A1B2C3;Čelní kost\n#00FF00;Temenní kost',
        // ADR 0009 R88: the areas with their stable ids, as processing stores them
        areas: [
          { areaId: 'area-celni', color: '#a1b2c3', name: 'Čelní kost' },
          { areaId: 'area-temenni', color: '#00ff00', name: 'Temenní kost' },
        ],
      },
    ],
    hasTextures: true,
    pending: null,
    usage: opts.legacyUsage ? { chapters: [] } : { chapters: [], quizzes: [] },
  });
  return _id.toHexString();
}

const quizInput = (modelId: string, over: Record<string, unknown> = {}) => ({
  name: 'Kvíz lebka',
  description: 'Popis',
  chapterId: null,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions: [
    {
      type: 'TEXTURE_CLICK',
      questionText: 'Klikněte na čelní kost',
      points: 1,
      modelId,
      textureId: 'tex-1',
      key: { type: 'TEXTURE_CLICK', areaId: 'area-celni' },
    },
  ],
  ...over,
});
async function createQuiz(modelId: string, over: Record<string, unknown> = {}): Promise<string> {
  const res = await http()
    .post('/api/quizzes')
    .set(await alice())
    .send(quizInput(modelId, over));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
const usageOf = async (modelId: string) =>
  (await t.db.collection(MODELS).findOne({ _id: new ObjectId(modelId) }))?.['usage'] as {
    chapters: { id: string }[];
    quizzes?: { id: string; name: string | null; state: string }[];
  };
const settled = (check: () => Promise<void>) => vi.waitFor(check, { timeout: ciMs(10_000), interval: 50 });
/** The relay has delivered everything (no pending events). */
const drained = () =>
  settled(async () => {
    expect(await t.db.collection(OUTBOX_COLLECTION).countDocuments({ status: { $ne: 'published' } })).toBe(0);
  });

describe('getModelForQuiz (R43, S3)', () => {
  it('gives the viewer file (converted GLB first), textures with file ids and primary flag, the version – never CSV or names', async () => {
    const id = await seedModel('Lebka', 'published');
    const api = app.get(ModelsPublicApi);
    const files = await api.getModelForQuiz(id);
    expect(files).toEqual({
      modelId: id,
      version: 1,
      fileId: 'glb-1',
      textures: [
        { textureId: 'tex-main', textureFileId: 'tex-main', isPrimary: true },
        { textureId: 'tex-1', textureFileId: 'tex-1', isPrimary: false },
      ],
    });
    expect(JSON.stringify(files)).not.toMatch(/Čelní|Kosti|Hlavní|csv|A1B2C3/i);
    const original = await seedModel('Bez GLB', 'draft', { viewer: false });
    expect((await api.getModelForQuiz(original))?.fileId).toBe('file-root');
    expect(await api.getModelForQuiz(new ObjectId().toHexString())).toBeNull();
    expect(await api.getModelForQuiz('not-an-oid')).toBeNull();
  });
});

describe('getChapterNames (QZ-004, chapters public API, main 30. 11.)', () => {
  it('names existing chapters, leaves missing ids out, refuses more than the bound', async () => {
    await t.db.collection('chapters').insertOne({ _id: 'ch-a', name: 'Mozek', state: 'draft' } as never);
    const api = app.get(ChaptersPublicApi);
    expect(await api.getChapterNames(['ch-a', 'gone', 'ch-a'])).toEqual(new Map([['ch-a', 'Mozek']]));
    expect(await api.getChapterNames([])).toEqual(new Map());
    await expect(
      api.getChapterNames(Array.from({ length: CHAPTER_NAMES_LIMIT + 1 }, (_, i) => `c${i}`)),
    ).rejects.toThrow();
  });
});

describe('quizzes in the models usage projection (MOD-010, ADR 0006 extension of R27)', () => {
  it('MOD-010: a model in a quiz → 409 MODEL_IN_USE with the quiz; state follows publishing; after QuizDeleted the model goes', async () => {
    const model = await seedModel('Lebka', 'published', { legacyUsage: true });
    const quizId = await createQuiz(model);
    await settled(async () =>
      expect((await usageOf(model)).quizzes).toEqual([{ id: quizId, name: 'Kvíz lebka', state: 'draft' }]),
    );
    const usage = await http()
      .get(`/api/models/${model}/usage`)
      .set(await alice());
    expect(usage.body).toEqual({
      chapters: [],
      quizzes: [{ id: quizId, name: 'Kvíz lebka', state: 'draft' }],
      hiddenQuizzes: 0,
    });
    const inUse = await http()
      .delete(`/api/models/${model}?version=1`)
      .set(await alice());
    expect([inUse.status, inUse.body.code, inUse.body.params]).toEqual([
      409,
      'MODEL_IN_USE',
      { chapters: [], quizzes: [{ id: quizId, name: 'Kvíz lebka' }] },
    ]);
    expect(
      (
        await http()
          .post(`/api/quizzes/${quizId}/publish`)
          .set(await alice())
          .send({ version: 1 })
      ).status,
    ).toBe(200);
    await settled(async () => expect((await usageOf(model)).quizzes?.[0]?.state).toBe('published'));
    const list = await http()
      .get('/api/models?inUse=true')
      .set(await alice());
    expect(list.body.elements.map((m: { id: string }) => m.id)).toContain(model);

    expect(
      (
        await http()
          .delete(`/api/quizzes/${quizId}?version=2`)
          .set(await alice())
      ).status,
    ).toBe(204);
    await settled(async () => expect((await usageOf(model)).quizzes).toEqual([]));
    expect(
      (
        await http()
          .delete(`/api/models/${model}?version=1`)
          .set(await alice())
      ).status,
    ).toBe(204);
  });

  it('a model of the pre-M3 shape (no usage.quizzes) is not in use and can be deleted', async () => {
    const model = await seedModel('Stará', 'draft', { legacyUsage: true });
    expect(
      (
        await http()
          .delete(`/api/models/${model}?version=1`)
          .set(await alice())
      ).status,
    ).toBe(204);
  });

  it('events.md: a late QuizModelsChanged v5 after QuizDeleted v6 does not bring the usage back (tombstone)', async () => {
    const model = await seedModel('Lebka', 'published');
    // Through the real outbox and relay, one event at a time, in the "wrong" order (events.md: order is not guaranteed).
    const mongo = app.get<MongoClient>(KIT_MONGO);
    const publisher = app.get(DomainEventPublisher);
    const deliver = async (type: string, data: Record<string, unknown>) => {
      const session = mongo.startSession();
      try {
        await session.withTransaction(() =>
          publisher.publish(session, { type, version: 1, aggregate: { type: 'quiz', id: 'q-x' }, data }),
        );
      } finally {
        await session.endSession();
      }
      await drained();
    };
    await deliver('QuizModelsChanged', { quizId: 'q-x', name: 'K', state: 'draft', modelIds: [model], version: 4 });
    expect((await usageOf(model)).quizzes).toHaveLength(1);
    await deliver('QuizDeleted', { quizId: 'q-x', name: 'K', ownerId: 'alice', modelIds: [model], version: 6 });
    await deliver('QuizModelsChanged', { quizId: 'q-x', name: 'K', state: 'draft', modelIds: [model], version: 5 });
    expect((await usageOf(model)).quizzes).toEqual([]);
    // A chapter with the same id string is a different entry (separate tracking collections).
    await deliver('ChapterModelsChanged', {
      chapterId: 'q-x',
      name: 'Kap',
      state: 'draft',
      modelIds: [model],
      version: 1,
    });
    expect((await usageOf(model)).chapters).toEqual([{ id: 'q-x', name: 'Kap', state: 'draft' }]);
  });

  it('ChapterDeleted through the outbox detaches the quizzes of the chapter (QZ-031) and they stay valid', async () => {
    const model = await seedModel('Lebka', 'published');
    const chapter = await http()
      .post('/api/chapters')
      .set(await alice())
      .send({
        name: 'Mozek',
        content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
        mainModelId: model,
        subchapterModels: [],
      });
    expect(chapter.status, JSON.stringify(chapter.body)).toBe(201);
    const quizId = await createQuiz(model, { chapterId: chapter.body.id });
    expect((await t.db.collection(QUIZZES_COLLECTION).findOne({ _id: quizId as never }))?.['chapterName']).toBe(
      'Mozek',
    );
    expect(
      (
        await http()
          .delete(`/api/chapters/${chapter.body.id}?version=1`)
          .set(await alice())
      ).status,
    ).toBe(204);
    await settled(async () => {
      const quiz = await t.db.collection(QUIZZES_COLLECTION).findOne({ _id: quizId as never });
      expect(quiz).toMatchObject({ chapterId: null, chapterName: null, version: 2 });
    });
    const again = await http()
      .post('/api/quizzes')
      .set(await alice())
      .send(quizInput(model, { chapterId: chapter.body.id }));
    expect(again.status).toBe(422);
  });

  it('R27 trigger: after a mix of writes the projection equals what the primary data (chapters, quizzes) say', async () => {
    const a = await seedModel('A', 'published');
    const b = await seedModel('B', 'published');
    const c = await seedModel('C', 'draft');
    const q1 = await createQuiz(a, { name: 'Q1' });
    const q2 = await createQuiz(b, { name: 'Q2' });
    await createQuiz(c, { name: 'Q3' });
    // q1 moves from model a to models b and c; q2 is deleted.
    const moved = await http()
      .put(`/api/quizzes/${q1}`)
      .set(await alice())
      .send({
        ...quizInput(b, { name: 'Q1' }),
        questions: [quizInput(b).questions[0], { ...quizInput(c).questions[0], questionText: 'Druhá' }],
        version: 1,
      });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(
      (
        await http()
          .delete(`/api/quizzes/${q2}?version=1`)
          .set(await alice())
      ).status,
    ).toBe(204);
    await drained();
    // Primary data → expected usage per model.
    const expected = new Map<string, string[]>();
    for (const doc of await t.db.collection(QUIZZES_COLLECTION).find({}).toArray())
      for (const m of doc['modelIds'] as string[])
        expected.set(m, [...(expected.get(m) ?? []), String(doc['_id'])].sort());
    for (const m of [a, b, c]) {
      const recorded = ((await usageOf(m)).quizzes ?? []).map((x) => x.id).sort();
      expect(recorded, `model ${m}`).toEqual(expected.get(m) ?? []);
    }
    expect(((await usageOf(a)).quizzes ?? []).length).toBe(0);
  });
});

describe('stored problems of quizzes and chapters after a model change (QZ-049, CH-039, AS-05, PV-8)', () => {
  it('a removed area → the quiz and the chapter over it both have issueCount 1 once the consumers ran (real relay)', async () => {
    const model = await seedModel('Lebka', 'published');
    const quizId = await createQuiz(model);
    const link = `<mark class="texture-link" data-model-id="${model}" data-texture-id="tex-1" data-area-id="area-celni">čelní kost</mark>`;
    const chapter = await http()
      .post('/api/chapters')
      .set(await alice())
      .send({
        name: 'Mozek',
        content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: `Viz ${link}.` } }] },
        mainModelId: model,
        subchapterModels: [],
      });
    expect(chapter.status, JSON.stringify(chapter.body)).toBe(201);
    await drained();
    const issueCount = async (collection: string, id: string) =>
      (await t.db.collection(collection).findOne({ _id: id as never }))?.['issueCount'];
    expect([await issueCount(QUIZZES_COLLECTION, quizId), await issueCount('chapters', chapter.body.id)]).toEqual([
      0, 0,
    ]);

    // The replacement switched to files without "Čelní kost" (as model-processing stores it, R88), then the owner edits
    // the metadata: a real ModelChanged from `models` through the outbox to both consumers.
    await t.db
      .collection(MODELS)
      .updateOne(
        { _id: new ObjectId(model) },
        { $set: { 'otherTextures.0.areas': [{ areaId: 'area-temenni', color: '#00ff00', name: 'Temenní kost' }] } },
      );
    const renamed = await http()
      .put(`/api/models/${model}`)
      .set({ ...(await alice()), 'Idempotency-Key': new ObjectId().toHexString() })
      .send({ name: 'Lebka 2', description: null, studentDescription: null, version: 1 });
    expect(renamed.status, JSON.stringify(renamed.body)).toBeLessThan(300);
    await settled(async () => {
      expect(await issueCount(QUIZZES_COLLECTION, quizId)).toBe(1);
      expect(await issueCount('chapters', chapter.body.id)).toBe(1);
    });
    const quizzes = await http()
      .get('/api/quizzes?hasIssues=true')
      .set(await alice());
    expect(quizzes.body).toMatchObject({ total: 1, elements: [{ id: quizId, issueCount: 1 }] });
    const chapters = await http()
      .get('/api/chapters?hasIssues=true')
      .set(await alice());
    expect(chapters.body).toMatchObject({ total: 1, elements: [{ id: chapter.body.id, issueCount: 1 }] });
    // Both consumers ran exactly once for that event (dedup by eventId is the relay's, AS-04).
    expect(await t.db.collection('quizzes_issue_models').findOne({ _id: model as never })).toMatchObject({
      version: 2,
    });
    expect(await t.db.collection('chapters_issue_models').findOne({ _id: model as never })).toMatchObject({
      version: 2,
    });
  });

  // DEVCR-PV-8 MINOR-1: the events each consumer subscribes to, delivered by the relay (not `handle()` called directly).
  it('ModelUnpublished and ModelPublished reach the quizzes (MODEL_NOT_PUBLISHED is a finding of the detail)', async () => {
    const model = await seedModel('Lebka', 'published');
    const quizId = await createQuiz(model);
    await drained();
    const stored = async () =>
      (await t.db.collection(QUIZZES_COLLECTION).findOne({ _id: quizId as never }))?.['issueCount'];
    expect(await stored()).toBe(0);
    const unpublished = await http()
      .post(`/api/models/${model}/unpublish`)
      .set({ ...(await alice()), 'Idempotency-Key': new ObjectId().toHexString() })
      .send({ version: 1 });
    expect(unpublished.status, JSON.stringify(unpublished.body)).toBe(200);
    await settled(async () => expect(await stored()).toBe(1));
    const published = await http()
      .post(`/api/models/${model}/publish`)
      .set({ ...(await alice()), 'Idempotency-Key': new ObjectId().toHexString() })
      .send({ version: unpublished.body.version });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    await settled(async () => expect(await stored()).toBe(0));
  });

  it('ModelDeleted reaches the chapters and the quizzes: links and questions to a gone model are problems', async () => {
    const model = await seedModel('Lebka', 'published');
    const quizId = await createQuiz(model);
    const link = `<mark class="texture-link" data-model-id="${model}" data-texture-id="tex-1" data-area-id="area-celni">čelní kost</mark>`;
    const chapter = await http()
      .post('/api/chapters')
      .set(await alice())
      .send({
        name: 'Mozek',
        content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: `Viz ${link}.` } }] },
        mainModelId: model,
        subchapterModels: [],
      });
    expect(chapter.status, JSON.stringify(chapter.body)).toBe(201);
    await drained();
    // The model is gone (deleteModel refuses a used model, #82, so the document goes directly) and its ModelDeleted
    // goes through the real outbox and relay, as `models` publishes it.
    await t.db.collection(MODELS).deleteOne({ _id: new ObjectId(model) });
    const session = app.get<MongoClient>(KIT_MONGO).startSession();
    try {
      await session.withTransaction(() =>
        app.get(DomainEventPublisher).publish(session, {
          type: 'ModelDeleted',
          version: 1,
          aggregate: { type: 'model', id: model },
          data: { modelId: model, name: 'Lebka', version: 9 },
        }),
      );
    } finally {
      await session.endSession();
    }
    await settled(async () => {
      expect((await t.db.collection('chapters').findOne({ _id: chapter.body.id }))?.['issueCount']).toBe(1);
      expect((await t.db.collection(QUIZZES_COLLECTION).findOne({ _id: quizId as never }))?.['issueCount']).toBe(1);
    });
  });
});

describe('chapter-access answers as getChapter (#374)', () => {
  it('an admin without the teacher role who owns a draft chapter neither reads it nor may start its quiz', async () => {
    const model = await seedModel('Lebka', 'published');
    const chapter = await http()
      .post('/api/chapters')
      .set(await alice())
      .send({
        name: 'Mozek',
        content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
        mainModelId: model,
        subchapterModels: [],
      });
    expect(chapter.status, JSON.stringify(chapter.body)).toBe(201);
    const chapterId = chapter.body.id as string;
    const quizId = await createQuiz(model, { chapterId });
    const published = await http()
      .post(`/api/quizzes/${quizId}/publish`)
      .set(await alice())
      .send({ version: 1 });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    // The draft chapter passes to carol (AUTH-006: an owner who is an admin but lost the teacher role).
    await t.db.collection('chapters').updateOne({ _id: chapterId as never }, { $set: { ownerId: 'carol' } });

    const take = (roles: string[]) => async () => {
      const principal: Principal = { sub: 'carol', roles: new Set(roles) as Principal['roles'] };
      const quiz = await app.get(QuizzesPublicApi).getQuizForAttempt(quizId, principal);
      expect(quiz, roles.join('+')).not.toBeNull();
      const facts = {
        ownerId: quiz!.ownerId,
        conditions: { published: quiz!.state === 'published', draft: false, 'chapter-access': quiz!.chapterAccess },
      };
      const chapterRead = await http()
        .get(`/api/chapters/${chapterId}`)
        .set(await auth('carol', roles));
      return {
        chapterAccess: quiz!.chapterAccess,
        take: decide(matrix, ['quiz.take'], principal, facts).ok,
        getChapter: chapterRead.status === 200,
      };
    };
    // getChapter refuses the admin-only owner, so the quiz of that chapter is closed to them as well.
    expect(await take(['admin', 'student'])()).toEqual({ chapterAccess: false, take: false, getChapter: false });
    expect(await take(['admin'])()).toEqual({ chapterAccess: false, take: false, getChapter: false });
    // With the teacher role (read-own) they read the chapter and may start its quiz.
    expect(await take(['teacher', 'admin'])()).toEqual({ chapterAccess: true, take: true, getChapter: true });
  });

  it('listQuizzes leaves out what that admin may not open; a teacher keeps it', async () => {
    const model = await seedModel('Lebka', 'published');
    const chapter = await http()
      .post('/api/chapters')
      .set(await alice())
      .send({
        name: 'Mozek',
        content: { blocks: [{ id: 'p1', type: 'paragraph', data: { text: 'Text.' } }] },
        mainModelId: model,
        subchapterModels: [],
      });
    expect(chapter.status, JSON.stringify(chapter.body)).toBe(201);
    await t.db.collection('chapters').updateOne({ _id: chapter.body.id as never }, { $set: { ownerId: 'carol' } });
    const publish = async (quizId: string) => {
      const res = await http()
        .post(`/api/quizzes/${quizId}/publish`)
        .set(await alice())
        .send({ version: 1 });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return quizId;
    };
    const ofDraftChapter = await publish(await createQuiz(model, { chapterId: chapter.body.id }));
    const ownDraft = await createQuiz(model);
    const ownPublished = await publish(await createQuiz(model));
    const foreignDraft = await createQuiz(model);
    await t.db
      .collection(QUIZZES_COLLECTION)
      .updateMany(
        { _id: { $in: [ofDraftChapter, ownDraft, ownPublished] as never[] } },
        { $set: { ownerId: 'carol' } },
      );

    const seen = async (roles: string[]) => {
      const list = await http()
        .get('/api/quizzes?size=50')
        .set(await auth('carol', roles));
      expect(list.status, JSON.stringify(list.body)).toBe(200);
      const ids = (list.body.elements as { id: string }[]).map((q) => q.id).sort();
      expect(list.body.total).toBe(ids.length);
      // The list and the summary of one quiz answer alike.
      for (const id of [ofDraftChapter, ownDraft, ownPublished, foreignDraft]) {
        const summary = await http()
          .get(`/api/quizzes/${id}/summary`)
          .set(await auth('carol', roles));
        expect(summary.status === 200, `${roles.join('+')} ${id}`).toBe(ids.includes(id));
      }
      return ids;
    };
    expect(await seen(['admin'])).toEqual([ownPublished, foreignDraft].sort());
    expect(await seen(['admin', 'student'])).toEqual([ownPublished, foreignDraft].sort());
    expect(await seen(['teacher', 'admin'])).toEqual([ofDraftChapter, ownDraft, ownPublished, foreignDraft].sort());
  });
});
