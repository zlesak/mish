import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { loadMatrix, OUTBOX_COLLECTION, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { defaultFlagValues } from '@mish/flags';
import { FlagsModule } from '../../../src/modules/flags';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../src/configure-app';
import { ModelsModule } from '../../../src/modules/models';
import { CHAPTERS_COLLECTION } from '../../../src/modules/chapters/chapter';
import { ChaptersModule, ChapterTextSearch } from '../../../src/modules/chapters/index';

/** The `search` port (R26); search's own SearchIndexModule provides it in the app. No content hits here. */
@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
  exports: [ChapterTextSearch],
})
class NoTextSearchModule {}

// Stage 3 (after M2-4): chapters with the *real* models module, no fake. Publishing asks the models module which
// models are published (#47, R25), ChapterModelsChanged reaches the models usage projection through the outbox, and a
// model in use cannot be deleted (MOD-010, R27). Also the gated /api/models JSON body limit (DEVCR-M2-4 MINOR-1).

const MODELS = 'models_models';
const USAGE = 'models_usage';

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        // Workers on: the outbox relay delivers ChapterModelsChanged to the models usage consumer.
        config: testConfig({ MONGO_URL: t.url, OUTBOX_POLL_MS: '20', QUEUE_POLL_MS: '20' }),
        matrix: loadMatrix(),
        logger: captureLogger().logger,
        keys: issuer.keys,
      }),
      NoTextSearchModule,
      ModelsModule,
      // The Moodle import route sits behind the `chapters.moodle-import` flag (M2-11): FEATURE_FLAGS must exist.
      FlagsModule.forRoot(defaultFlagValues()),
      ChaptersModule,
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
  for (const c of [CHAPTERS_COLLECTION, MODELS, USAGE, OUTBOX_COLLECTION, 'kit_idempotency']) {
    await t.db.collection(c).deleteMany({});
  }
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const alice = () => auth('alice', ['teacher']);
const bart = () => auth('bart', ['student']);

/** A processed model as the models module stores it (ready, with a file tree), owned by alice. */
async function seedModel(name: string, state: 'draft' | 'published'): Promise<string> {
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
    ownerId: 'alice',
    created: now,
    updated: now,
    version: 1,
    files: { model: { fileId: new ObjectId().toHexString(), name: `${name}.glb` } },
    fileIds: [],
    mainTexture: null,
    otherTextures: [],
    hasTextures: false,
    pending: null,
    usage: { chapters: [] },
  });
  return _id.toHexString();
}

const chapterInput = (mainModelId: string, subModelId?: string) => ({
  name: 'Lebka',
  content: {
    blocks: [
      { id: 'p1', type: 'paragraph', data: { text: 'Úvod.' } },
      { id: 'h1', type: 'header', data: { text: 'Mozkovna', level: 1 } },
      { id: 'p2', type: 'paragraph', data: { text: 'Text.' } },
    ],
  },
  mainModelId,
  subchapterModels: subModelId === undefined ? [] : [{ headingBlockId: 'h1', modelId: subModelId }],
});

describe('chapters with the real models module (R25, #47, R27, MOD-010)', () => {
  it('a draft model blocks publishing (MODEL_NOT_PUBLISHED with its name); without it the chapter publishes', async () => {
    const lebka = await seedModel('Lebka', 'published');
    const panev = await seedModel('Pánev', 'draft');
    const created = await http()
      .post('/api/chapters')
      .set(await alice())
      .send(chapterInput(lebka, panev));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id as string;

    const refused = await http()
      .post(`/api/chapters/${id}/publish`)
      .set(await alice())
      .send({ version: 1 });
    expect([refused.status, refused.body.code, refused.body.params]).toEqual([
      422,
      'MODEL_NOT_PUBLISHED',
      { models: [{ id: panev, name: 'Pánev' }] },
    ]);

    const updated = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...chapterInput(lebka), version: 1 });
    expect(updated.status).toBe(200);
    const published = await http()
      .post(`/api/chapters/${id}/publish`)
      .set(await alice())
      .send({ version: 2 });
    expect([published.status, published.body.chapter.state]).toEqual([200, 'published']);
  });

  it('a model that does not exist is refused on save (CH-005, models.getAreas → null)', async () => {
    const res = await http()
      .post('/api/chapters')
      .set(await alice())
      .send(chapterInput(new ObjectId().toHexString()));
    expect([res.status, res.body.errors]).toEqual([422, [{ pointer: '/mainModelId', code: 'MODEL_NOT_FOUND' }]]);
  });

  it('ChapterModelsChanged reaches the usage projection: a model in use → 409 MODEL_IN_USE; after the chapter is deleted it can go', async () => {
    const lebka = await seedModel('Lebka', 'published');
    const created = await http()
      .post('/api/chapters')
      .set(await alice())
      .send(chapterInput(lebka));
    expect(created.status).toBe(201);
    const id = created.body.id as string;

    // The relay delivers the event to the models module's consumer (eventual, AS-05).
    await vi.waitFor(
      async () => {
        const model = await t.db.collection(MODELS).findOne({ _id: new ObjectId(lebka) });
        expect((model?.['usage'] as { chapters: { id: string }[] }).chapters.map((c) => c.id)).toEqual([id]);
      },
      { timeout: ciMs(10_000), interval: 50 },
    );
    const inUse = await http()
      .delete(`/api/models/${lebka}?version=1`)
      .set(await alice());
    expect([inUse.status, inUse.body.code, inUse.body.params?.chapters]).toEqual([
      409,
      'MODEL_IN_USE',
      [{ id, name: 'Lebka' }],
    ]);

    expect(
      (
        await http()
          .delete(`/api/chapters/${id}?version=1`)
          .set(await alice())
      ).status,
    ).toBe(204);
    await vi.waitFor(
      async () => {
        const model = await t.db.collection(MODELS).findOne({ _id: new ObjectId(lebka) });
        expect((model?.['usage'] as { chapters: unknown[] }).chapters).toEqual([]);
      },
      { timeout: ciMs(10_000), interval: 50 },
    );
    const model = await t.db.collection(MODELS).findOne({ _id: new ObjectId(lebka) });
    expect(
      (
        await http()
          .delete(`/api/models/${lebka}?version=${model?.['version'] as number}`)
          .set(await alice())
      ).status,
    ).toBe(204);
  });
});

// MOD-041: the picture in the lists is the main model's, for who may read that model; `models` decides.
describe('the picture of a chapter in the lists (#674)', () => {
  const carla = () => auth('carla', ['teacher']);
  const root = () => auth('root', ['admin']);

  /** A published model with a picture; `state` and the owner as asked. */
  async function pictured(name: string, state: 'draft' | 'published' = 'published', ownerId = 'alice') {
    const id = await seedModel(name, state);
    await t.db
      .collection(MODELS)
      .updateOne({ _id: new ObjectId(id) }, { $set: { ownerId, picture: { id: `pic-${name}`, sha256: 'x' } } });
    return id;
  }

  /** A published chapter over `modelId` that bart reads as the student of a course. */
  async function chapterOver(modelId: string, owner = 'alice'): Promise<string> {
    const created = await http()
      .post('/api/chapters')
      .set(await auth(owner, ['teacher']))
      .send(chapterInput(modelId));
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id as string;
    await t.db.collection<{ _id: string }>(CHAPTERS_COLLECTION).updateOne(
      { _id: id },
      {
        $set: {
          state: 'published',
          accessGrants: ['bart', 'root'].map((userId) => ({
            id: `g-${userId}`,
            target: { type: 'user', userId },
            validFrom: null,
            validTo: null,
            origin: { type: 'course', courseId: 'c1', courseGrantId: 'cg1' },
            creatorId: owner,
            created: new Date(),
          })),
        },
      },
    );
    return id;
  }

  /** chapter id → picture id, as `listChapters` and the reading overview give them to `who`. */
  async function pictures(who: { Authorization: string }, chapterId: string) {
    const list = await http().get('/api/chapters').set(who);
    expect(list.status, JSON.stringify(list.body)).toBe(200);
    await http().put(`/api/chapters/${chapterId}/reading-progress`).set(who).send({ subchapterId: 'h1', read: true });
    const reading = await http().get('/api/chapters/reading-progress').set(who);
    expect(reading.status, JSON.stringify(reading.body)).toBe(200);
    const of = (chapter: { id: string; mainModelPictureId?: string | null }) =>
      [chapter.id, chapter.mainModelPictureId] as const;
    return {
      list: Object.fromEntries((list.body.elements as { id: string }[]).map(of)),
      reading: Object.fromEntries((reading.body.elements as { chapter: { id: string } }[]).map((e) => of(e.chapter))),
    };
  }

  it('a student of a course gets it for a published model, and loses it when the model is taken back', async () => {
    const lebka = await pictured('Lebka');
    const id = await chapterOver(lebka);
    expect(await pictures(await bart(), id)).toEqual({ list: { [id]: 'pic-Lebka' }, reading: { [id]: 'pic-Lebka' } });

    await t.db.collection(MODELS).updateOne({ _id: new ObjectId(lebka) }, { $set: { state: 'draft' } });
    expect(await pictures(await bart(), id)).toEqual({ list: { [id]: null }, reading: { [id]: null } });
  });

  it('a draft model is nothing to a student: the same null as no picture, and no error', async () => {
    const id = await chapterOver(await pictured('Koncept', 'draft'));
    expect((await pictures(await bart(), id)).list).toEqual({ [id]: null });
  });

  it("the owner of the chapter and an admin with the teacher role get what they may read of another's draft", async () => {
    const theirs = await pictured('Cizi', 'draft', 'carla');
    const id = await chapterOver(theirs);
    for (const who of [await alice(), await auth('root', ['teacher', 'admin']), await carla()]) {
      expect((await pictures(who, id)).list).toEqual({ [id]: 'pic-Cizi' });
    }
    // An admin without the teacher role reads it by a grant, and may read any draft model.
    expect((await pictures(await root(), id)).list[id]).toBe('pic-Cizi');
  });

  it('the detail and the summary of a chapter carry no picture', async () => {
    const id = await chapterOver(await pictured('Lebka'));
    for (const path of [`/api/chapters/${id}`, `/api/chapters/${id}/summary`]) {
      const res = await http()
        .get(path)
        .set(await alice());
      expect([res.status, res.body.id]).toEqual([200, id]);
      expect(res.body).not.toHaveProperty('mainModelPictureId');
    }
  });

  it('a model without a picture and a model that is gone give null', async () => {
    const bare = await chapterOver(await seedModel('Holy', 'published'));
    const gone = await pictured('Pryc');
    const orphan = await chapterOver(gone);
    await t.db.collection(MODELS).deleteOne({ _id: new ObjectId(gone) });
    expect((await pictures(await alice(), bare)).list).toEqual({ [bare]: null, [orphan]: null });
  });
});

describe('gated JSON body limit of /api/models (DEVCR-M2-4 MINOR-1, T-B4)', () => {
  /** A createModel-shaped body over the default 100 kB (a long description, MOD-017). */
  const body = JSON.stringify({ name: 'Lebka', description: 'x'.repeat(300_000), files: [] });
  const post = (headers: Record<string, string>) =>
    http().post('/api/models').set(headers).set('Content-Type', 'application/json').send(body);

  it('anonymous → 401 and student → 403, the body never parsed; a teacher’s body is read (not 413)', async () => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const anon = await post({});
      const student = await post(await bart());
      expect([anon.status, anon.body.code]).toEqual([401, 'UNAUTHENTICATED']);
      expect([student.status, student.body.code]).toEqual([403, 'ROLE_REQUIRED']);
      expect(parse.mock.calls.some(([text]) => typeof text === 'string' && text.length > 100_000)).toBe(false);
    } finally {
      parse.mockRestore();
    }
    const teacher = await post(await alice());
    expect(teacher.status).not.toBe(413);
    expect(teacher.status).toBeLessThan(500);
  });
});
