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
import { repeatAfterLostCommit } from '../../lost-commit';
import { parseQuiz, type Quiz } from '@mish/quiz-core';
import {
  MalformedEventError,
  cellCases,
  decide,
  DomainEventPublisher,
  KIT_MONGO,
  loadMatrix,
  OUTBOX_COLLECTION,
  requiredRoles,
  ServiceKitModule,
  type CellCase,
  type OutboxDocument,
  type Principal,
} from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { ChaptersPublicApi, ChapterTextSearch } from '../../../src/modules/chapters';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsPublicApi, type ModelAreas, type PublishedModelRef } from '../../../src/modules/models';
import { ChapterDeletedConsumer } from '../../../src/modules/quizzes/chapter-deleted.consumer';
import { QUIZ_ISSUE_MODELS_COLLECTION } from '../../../src/modules/quizzes/issue-projection';
import { QuizModelChangedConsumer } from '../../../src/modules/quizzes/model-changed.consumer';
import { QuizzesModule, QuizzesPublicApi } from '../../../src/modules/quizzes/index';
import { QuizOwnerDirectory, QuizTargets } from '../../../src/modules/quizzes/ports';
import { TIME_EXCEPTIONS_COLLECTION, type TimeExceptionsDocument } from '../../../src/modules/quizzes/time-exceptions';
import { CHAPTER_GUARDS_COLLECTION, QUIZZES_COLLECTION, type QuizDocument } from '../../../src/modules/quizzes/quiz';
import { makeItemId, QuizzesService } from '../../../src/modules/quizzes/quizzes.service';
import { gateAreas, settledWithin } from '../../shared/areas-gate.fixture';
import { areaIdOf, modelAreas } from '../../shared/areas.fixture';
import { afterNextRead } from '../../shared/write-races';
import {
  AUTHORS,
  AUTHORS_ASCENDING,
  EMPTY_AFTER_FOLDING,
  HITS,
  MISSES,
  SEARCHED_NAME,
} from '../../shared/name-queries';

// The quizzes module end to end on a Testcontainers Mongo replica set (M3-4 Done): QZ rules of the service layer, the
// key only for owner and admin (AUTH-013, S1, S2/QZ-045), read access by the matrix in detail and list (D7, R49),
// versions (QZ-033), events in the outbox in the write's transaction, the ChapterDeleted consumer (QZ-031), the 1 MiB
// body limit, the port for `assessment`, every matrix cell of quiz.* over HTTP, contract shapes.

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();

// --------------------------------------------------------------------------------------------------- fakes

interface FakeModel {
  name: string;
  published: boolean;
  areas: ModelAreas;
}
const models = new Map<string, FakeModel>();
const modelCalls = { getModelForQuiz: 0 };
const fakeModels: ModelsPublicApi = {
  getPublishedModels: async (ids) => {
    const out: PublishedModelRef[] = [];
    for (const id of new Set(ids))
      if (models.get(id)?.published) out.push({ id, name: models.get(id)!.name, version: 3 });
    return out;
  },
  getAreas: async (id) => models.get(id)?.areas ?? null,
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async (ids) =>
    new Map(ids.flatMap((id) => (models.has(id) ? [[id, models.get(id)!.name] as const] : []))),
  getModelForQuiz: async (id) => {
    modelCalls.getModelForQuiz++;
    return models.has(id)
      ? {
          modelId: id,
          version: 3,
          fileId: `f-${id}`,
          textures: [{ textureId: 't1', textureFileId: 'tf-1', isPrimary: true }],
        }
      : null;
  },
};

/** Chapters: existing ones with names; `ch-hidden` exists but nobody may read it (chapter-access false for every role). */
const chapterNames = new Map<string, string>();
/** QZ-091 is chapter-join.test.ts; here the caller may join every chapter that exists. */
const fakeChapters = {
  iterateChaptersForIndex: async function* () {},
  getChapterForIndex: async () => null,
  filterReadable: async (_p: Principal, ids: readonly string[]) =>
    [...new Set(ids)].filter((id) => chapterNames.has(id) && id !== 'ch-hidden'),
  readableQuickChapters: async () => [],
  getChapterNames: async (ids: readonly string[]) =>
    new Map(ids.flatMap((id) => (chapterNames.has(id) ? [[id, chapterNames.get(id)!] as const] : []))),
  joinRight: async () => 'allowed',
} as unknown as ChaptersPublicApi;

const owners = { allow: true };
const anyTargets: QuizTargets = {
  grantableGroup: async (_p, id) => ({ id }),
  grantedGroups: async () => new Map(),
  holdGroup: async () => true,
  groupIdsOf: async () => [],
  isStudent: async () => true,
  displayNames: async () => new Map(),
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
      NoTextSearchModule,
      FlagsModule.forRoot(defaultFlagValues()),
      QuizzesModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModels)
    .overrideProvider(ChaptersPublicApi)
    .useValue(fakeChapters)
    .overrideProvider(QuizOwnerDirectory)
    .useValue({ isTeacher: async () => owners.allow })
    .overrideProvider(QuizTargets)
    .useValue(anyTargets)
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
  models.set('m-pub', { name: 'Lebka', published: true, areas: modelAreas({ t1: ['#a1b2c3', '#00ff00'] }) });
  models.set('m-draft', { name: 'Pánev koncept', published: false, areas: modelAreas({ t1: ['#a1b2c3'] }) });
  chapterNames.clear();
  chapterNames.set('ch-1', 'Mozek');
  chapterNames.set('ch-hidden', 'Skrytá');
  owners.allow = true;
  modelCalls.getModelForQuiz = 0;
  for (const c of [
    QUIZZES_COLLECTION,
    CHAPTER_GUARDS_COLLECTION,
    QUIZ_ISSUE_MODELS_COLLECTION,
    OUTBOX_COLLECTION,
    'kit_idempotency',
    TIME_EXCEPTIONS_COLLECTION,
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const alice = () => auth('alice', ['teacher']);
const dana = () => auth('dana', ['teacher']);
const bart = () => auth('bart', ['student']);
const carol = () => auth('carol', ['admin']);
type Who = () => Promise<Record<string, string>>;
const quizzes = () => t.db.collection<QuizDocument>(QUIZZES_COLLECTION);
const outbox = () => t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);
const eventsOf = async (id: string) =>
  (await outbox().find({ 'envelope.aggregate.id': id }).toArray())
    .map((d) => d.envelope)
    .sort(
      (a, b) =>
        (a.data as { version: number }).version - (b.data as { version: number }).version ||
        a.type.localeCompare(b.type),
    );

// --------------------------------------------------------------------------------------------------- builders

const CANARY = 'KANAREK-1';
const AREA = '#a1b2c3';
const item = (itemId: string, text = itemId.toUpperCase()) => ({ itemId, text });
const single = () => ({
  type: 'SINGLE_CHOICE',
  questionText: 'Která kost je v lebce?',
  points: 1,
  options: [item('a'), item('b')],
  key: { type: 'SINGLE_CHOICE', correctItemId: 'b' },
});
const multiple = () => ({
  type: 'MULTIPLE_CHOICE',
  questionText: 'Vyberte svaly',
  points: 2,
  options: [item('a'), item('b'), item('c')],
  key: { type: 'MULTIPLE_CHOICE', correctItemIds: ['a', 'c'] },
});
const open = (answers = [CANARY]) => ({
  type: 'OPEN_TEXT',
  questionText: 'Jak se jmenuje kost?',
  points: 1,
  placeholder: 'Napište název',
  key: { type: 'OPEN_TEXT', acceptableAnswers: answers, exactMatch: false },
});
const matching = () => ({
  type: 'MATCHING',
  questionText: 'Přiřaďte',
  points: 3,
  leftItems: [item('l1'), item('l2'), item('l3')],
  rightItems: [item('r1'), item('r2'), item('r3')],
  key: { type: 'MATCHING', correctMatches: { l1: 'r1', l2: 'r2', l3: 'r3' } },
});
const ordering = (n = 4) => ({
  type: 'ORDERING',
  questionText: 'Seřaďte shora dolů',
  points: 2,
  items: Array.from({ length: n }, (_, i) => item(`o${i + 1}`, `Položka ${i + 1}`)),
  key: { type: 'ORDERING', correctOrder: Array.from({ length: n }, (_, i) => `o${i + 1}`) },
});
const texture = (modelId = 'm-pub', color = AREA) => ({
  type: 'TEXTURE_CLICK',
  questionText: 'Klikněte na čelní kost',
  points: 1,
  modelId,
  textureId: 't1',
  key: { type: 'TEXTURE_CLICK', areaId: areaIdOf(color) },
});
const allTypes = () => [single(), multiple(), open(), matching(), ordering(), texture()];
const input = (over: Record<string, unknown> = {}) => ({
  name: 'Kvíz o Mozku',
  description: 'Opakování lebky',
  chapterId: null,
  timeLimit: 10,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions: allTypes(),
  ...over,
});

async function create(over: Record<string, unknown> = {}, who: Who = alice, headers: Record<string, string> = {}) {
  return http()
    .post('/api/quizzes')
    .set({ ...(await who()), ...headers })
    .send(input(over));
}
/** The parts of a QuizWithAnswers response the tests read. */
interface QView {
  questionId: string;
  questionText: string;
  placeholder?: string;
  options: { itemId: string }[];
  items: { itemId: string }[];
  rightItems: { itemId: string }[];
  [field: string]: unknown;
}
type QuizBody = { id: string; version: number; created: string; name: string; questions: QView[] } & Record<
  string,
  unknown
>;
async function createQuiz(over: Record<string, unknown> = {}, who: Who = alice) {
  const res = await create(over, who);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as QuizBody;
}
const publish = async (id: string, version: number, who: Who = alice) =>
  http()
    .post(`/api/quizzes/${id}/publish`)
    .set(await who())
    .send({ version });
const get = async (url: string, who: Who) =>
  http()
    .get(url)
    .set(await who());

// ------------------------------------------------------------------------------------------------- contract (ajv)

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'quiz.yaml']) {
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
const S = (name: string) => `quiz.yaml#/components/schemas/${name}`;
const PROBLEM = 'common.yaml#/components/schemas/Problem';
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ------------------------------------------------------------------------------------------------- create and read

describe('createQuiz with Idempotency-Key (#737)', () => {
  it('a quiz whose commit is not answered is not created a second time', async () => {
    const made = await repeatAfterLostCommit(
      app.get<MongoClient>(KIT_MONGO),
      async () => (await quizzes().countDocuments()) > 0,
      async () => create({}, alice, { 'Idempotency-Key': 'lost-commit-quiz' }),
    );
    expect((await quizzes().find().toArray()).map((q) => String(q._id))).toEqual([made]);
  });
});

describe('create and read (QZ-034, QZ-037, QZ-004, QZ-028, QZ-036)', () => {
  it('QZ-034/QZ-037: draft, server ids, key remapped, caller is author and owner, version 1, Location; QuizWithAnswers', async () => {
    const res = await create({ id: 'x', state: 'published', ownerId: 'mallory' });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.headers['location']).toBe(`/api/quizzes/${res.body.id}`);
    expect(res.body).toMatchObject({
      state: 'draft',
      creatorId: 'alice',
      ownerId: 'alice',
      version: 1,
      questionCount: 6,
      maxScore: 10,
      hasTextureQuestion: true,
      chapterId: null,
      chapterName: null,
      issues: [],
    });
    expect(res.body.id).not.toBe('x');
    const ord = res.body.questions[4];
    const ids = ord.items.map((i: { itemId: string }) => i.itemId);
    expect(ids).not.toContain('o1');
    // The key follows the re-minted ids (author order = correct order here).
    expect(ord.key).toEqual({ type: 'ORDERING', correctOrder: ids });
    const m = res.body.questions[3];
    expect(m.key.correctMatches).toEqual(
      Object.fromEntries(m.leftItems.map((l: { itemId: string }, i: number) => [l.itemId, m.rightItems[i].itemId])),
    );
    expectShape(S('QuizWithAnswers'), res.body);
  });

  it('R41 (PLAN §8 makeId): every server itemId is a random UUID v4, so sorting by id says nothing about the author order', async () => {
    const res = await create();
    const all = (res.body.questions as Record<string, { itemId: string }[]>[]).flatMap((q) =>
      ['options', 'items', 'leftItems', 'rightItems'].flatMap((f) => (q[f] ?? []).map((i) => i.itemId)),
    );
    expect(all.length).toBeGreaterThan(10);
    for (const id of all) expect(id).toMatch(UUID_V4);
    // Statistics over the real id source: author order = key; share of "sorted by id = key" ≈ 1/4! (≤ 1/24 + 0.04).
    let hits = 0;
    const runs = 1000;
    for (let r = 0; r < runs; r++) {
      const parsed = parseQuiz(input({ questions: [ordering()] }) as never, { makeId: makeItemId });
      if (!parsed.ok) throw new Error('fixture invalid');
      const q = parsed.quiz.questions[0] as Extract<Quiz['questions'][number], { type: 'ORDERING' }>;
      const sorted = q.items.map((i) => i.itemId).sort();
      if (sorted.every((id, i) => id === q.key.correctOrder[i])) hits++;
    }
    expect(hits / runs).toBeLessThanOrEqual(1 / 24 + 0.04);
  });

  it('QZ-037: an update keeps itemIds of the same question, re-mints temporary ones and remaps the key', async () => {
    const q = await createQuiz({ questions: [single()] });
    const [a, b] = q.questions[0]!.options as { itemId: string }[];
    const res = await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await alice())
      .send(
        input({
          version: 1,
          questions: [
            {
              ...single(),
              questionId: q.questions[0]!.questionId,
              options: [item(a!.itemId), item(b!.itemId), item('tmp-new')],
              key: { type: 'SINGLE_CHOICE', correctItemId: 'tmp-new' },
            },
          ],
        }),
      );
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const opts = res.body.questions[0].options.map((o: { itemId: string }) => o.itemId);
    expect(opts.slice(0, 2)).toEqual([a!.itemId, b!.itemId]);
    expect(opts[2]).toMatch(UUID_V4);
    expect(res.body.questions[0].key.correctItemId).toBe(opts[2]);
    expect(res.body.version).toBe(2);
  });

  it('QZ-004: the chapter must exist and its name is stored; a quiz without a chapter has no chapter name', async () => {
    const withChapter = await createQuiz({ chapterId: 'ch-1' });
    expect(withChapter).toMatchObject({ chapterId: 'ch-1', chapterName: 'Mozek' });
    const gone = await create({ chapterId: 'gone' });
    expect(gone.status).toBe(422);
    expect(gone.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ pointer: '/chapterId', code: 'CHAPTER_NOT_FOUND' }],
    });
    expectShape(PROBLEM, gone.body);
    expect(await quizzes().countDocuments()).toBe(1);
  });

  it('QZ-028: an update keeps author, owner and created; read-only fields in the body are ignored', async () => {
    const q = await createQuiz();
    const res = await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await alice())
      .send({ ...input({ name: 'Nový' }), version: 1, creatorId: 'x', ownerId: 'x', created: '2020-01-01T00:00:00Z' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ name: 'Nový', creatorId: 'alice', ownerId: 'alice', created: q.created });
  });

  it('QZ-036: texts are plain text, stored literally', async () => {
    const html = '<img src=x onerror=alert(1)>';
    const q = await createQuiz({ name: html, questions: [{ ...single(), questionText: html }] });
    expect(q.name).toBe(html);
    expect(q.questions[0]!.questionText).toBe(html);
  });

  it('placeholder of an open question (quiz.yaml): stored and returned; over 500 characters → 400', async () => {
    const q = await createQuiz({ questions: [open()] });
    expect(q.questions[0]!.placeholder).toBe('Napište název');
    const dq = await get(`/api/quizzes/${q.id}`, dana);
    expect(dq.body.questions[0].placeholder).toBe('Napište název');
    const long = await create({ questions: [{ ...open(), placeholder: 'x'.repeat(501) }] });
    expect(long.status).toBe(400);
  });
});

// ------------------------------------------------------------------------------------------------- validation

describe('validation on save (QZ-006, QZ-011, QZ-024, QZ-035, R40, hostile input)', () => {
  it('QZ-006: a question without key is a shape error (400) with a pointer', async () => {
    const { key: _key, ...noKey } = single();
    const res = await create({ questions: [noKey] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('REQUEST_INVALID');
    expect(res.body.errors[0].pointer).toMatch(/^\/questions\/0/);
  });

  it('R40: a missing exactMatch is 400, not an implicit value', async () => {
    const q = open();
    const res = await create({ questions: [{ ...q, key: { type: 'OPEN_TEXT', acceptableAnswers: ['x'] } }] });
    expect(res.status).toBe(400);
  });

  it('QZ-011: a broken question is named by pointer and number (from 1)', async () => {
    const res = await create({
      questions: [single(), { ...ordering(), key: { type: 'ORDERING', correctOrder: ['o1', 'o2'] } }],
    });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors[0]).toMatchObject({ pointer: '/questions/1/key/correctOrder', params: { question: 2 } });
  });

  it('QZ-035: 101 questions → 422 /questions with params.max; the limits are domain rules, not shape', async () => {
    const res = await create({ questions: Array.from({ length: 101 }, single) });
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([{ pointer: '/questions', code: 'QUIZ_TOO_MANY_QUESTIONS', params: { max: 100 } }]);
    const name = await create({ name: 'x'.repeat(201) });
    expect(name.status).toBe(422);
    expect(name.body.errors[0]).toMatchObject({ pointer: '/name', params: { max: 200 } });
  });

  it('QZ-024: a missing model or texture → VALIDATION_FAILED; an area outside the CSV → AREA_NOT_FOUND; a draft model is fine on save', async () => {
    const gone = await create({ questions: [texture('m-gone')] });
    expect(gone.status).toBe(422);
    expect(gone.body.errors).toEqual([
      { pointer: '/questions/0/modelId', code: 'MODEL_NOT_FOUND', params: { question: 1 } },
    ]);
    const tex = await create({ questions: [{ ...texture(), textureId: 'other' }] });
    expect(tex.body.errors[0]).toMatchObject({ pointer: '/questions/0/textureId', code: 'TEXTURE_NOT_FOUND' });
    const area = await create({ questions: [texture('m-pub', '#123456')] });
    expect(area.status).toBe(422);
    expect(area.body).toMatchObject({
      code: 'AREA_NOT_FOUND',
      errors: [{ pointer: '/questions/0/key/areaId', code: 'AREA_NOT_FOUND' }],
    });
    // The 422 never echoes the expected value (S11).
    expect(JSON.stringify(area.body)).not.toContain('a1b2c3');
    expect((await create({ questions: [texture('m-draft')] })).status).toBe(201);
  });

  it('hostile: prototype keys, wrong types and huge lists never crash or pollute (R42 bounds)', async () => {
    const proto = await create({
      questions: [
        { ...matching(), key: { type: 'MATCHING', correctMatches: JSON.parse('{"__proto__":"r1","l2":"r2"}') } },
      ],
    });
    expect([400, 422]).toContain(proto.status);
    expect(({} as Record<string, unknown>)['r1']).toBeUndefined();
    const ctor = await create({ questions: [{ ...single(), type: 'constructor' }] });
    expect(ctor.status).toBe(400);
    const many = await create({
      questions: [{ ...single(), options: Array.from({ length: 20_000 }, (_, i) => item(`i${i}`)) }],
    });
    expect(many.status).toBe(422);
    expect(many.body.errors).toHaveLength(1);
    const types = await create({ timeLimit: 'ten', questions: 'all' });
    expect(types.status).toBe(400);
    expect(await quizzes().countDocuments()).toBe(0);
  });
});

// -------------------------------------------------------------------------------------- reading: who sees what

describe('reading questions and the key (QZ-038, AUTH-013, QZ-045, Q10 A, Q16)', () => {
  it('QZ-038: a student gets 403 ROLE_REQUIRED on getQuiz and getQuizWithAnswers; the summary has no questions', async () => {
    const q = await createQuiz();
    await publish(q.id, 1);
    for (const url of [`/api/quizzes/${q.id}`, `/api/quizzes/${q.id}/with-answers`]) {
      const res = await get(url, bart);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ROLE_REQUIRED');
    }
    const summary = await get(`/api/quizzes/${q.id}/summary`, bart);
    expect(summary.status).toBe(200);
    expect(summary.body).not.toHaveProperty('questions');
    expectShape(S('QuickQuiz'), summary.body);
  });

  it('AUTH-013: owner and admin read the key; another teacher reads questions without it and gets 403 on with-answers', async () => {
    const q = await createQuiz();
    expect((await get(`/api/quizzes/${q.id}/with-answers`, alice)).status).toBe(200);
    const admin = await get(`/api/quizzes/${q.id}/with-answers`, carol);
    expect(admin.status).toBe(200);
    expectShape(S('QuizWithAnswers'), admin.body);
    const other = await get(`/api/quizzes/${q.id}/with-answers`, dana);
    expect(other.status).toBe(403);
    const questions = await get(`/api/quizzes/${q.id}`, dana);
    expect(questions.status).toBe(200);
    expectShape(S('Quiz'), questions.body);
    for (const question of questions.body.questions) expect(question).not.toHaveProperty('key');
  });

  it('QZ-045: getQuiz returns ordering items and the matching right column sorted by itemId, never in author order', async () => {
    // With 6 random ids the author order equals the sorted order with probability 1/720; retry until it differs so the
    // assertion would catch an author-order view.
    let q: Awaited<ReturnType<typeof createQuiz>> | undefined;
    for (let i = 0; i < 5; i++) {
      const c = await createQuiz({
        questions: [
          ordering(6),
          {
            ...matching(),
            leftItems: [item('l1'), item('l2'), item('l3'), item('l4'), item('l5'), item('l6')],
            rightItems: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'].map((r) => item(r)),
            key: { type: 'MATCHING', correctMatches: { l1: 'r1', l2: 'r2', l3: 'r3', l4: 'r4', l5: 'r5', l6: 'r6' } },
          },
        ],
      });
      const author = c.questions[0]!.items.map((x: { itemId: string }) => x.itemId);
      if (author.join() !== [...author].sort().join()) {
        q = c;
        break;
      }
    }
    expect(q).toBeDefined();
    const authorItems = q!.questions[0]!.items.map((x: { itemId: string }) => x.itemId);
    const authorRight = q!.questions[1]!.rightItems.map((x: { itemId: string }) => x.itemId);
    const res = await get(`/api/quizzes/${q!.id}`, dana);
    const items = res.body.questions[0].items.map((x: { itemId: string }) => x.itemId);
    const right = res.body.questions[1].rightItems.map((x: { itemId: string }) => x.itemId);
    expect(items).toEqual([...authorItems].sort());
    expect(items).not.toEqual(authorItems);
    expect(right).toEqual([...authorRight].sort());
    // Choices and the left column keep the author order (R41).
    expect(res.body.questions[1].leftItems.map((x: { text: string }) => x.text)).toEqual([
      'L1',
      'L2',
      'L3',
      'L4',
      'L5',
      'L6',
    ]);
  });

  it(`S1 canary: ${CANARY} and the correct area colour appear in no response a non-owner can reach, nor in events or logs`, async () => {
    const q = await createQuiz({ chapterId: 'ch-1', showCorrectAnswers: false });
    const pub = await publish(q.id, 1);
    expect(pub.status, JSON.stringify(pub.body)).toBe(200);
    expect(JSON.stringify(pub.body)).not.toContain(CANARY);
    const reachable: [string, Who][] = [
      ['/api/quizzes', bart],
      [`/api/quizzes/${q.id}/summary`, bart],
      [`/api/quizzes?chapterId=ch-1`, bart],
      [`/api/quizzes?searchText=mozku`, bart],
      [`/api/quizzes/${q.id}`, bart],
      [`/api/quizzes/${q.id}/with-answers`, bart],
      ['/api/quizzes', dana],
      [`/api/quizzes/${q.id}`, dana],
      [`/api/quizzes/${q.id}/summary`, dana],
      [`/api/quizzes/${q.id}/with-answers`, dana],
      [`/api/quizzes/${q.id}`, carol],
    ];
    for (const [url, who] of reachable) {
      const body = JSON.stringify((await get(url, who)).body);
      expect(body, url).not.toContain(CANARY);
      expect(body.toLowerCase(), url).not.toContain(AREA);
      expect(body, url).not.toContain(areaIdOf(AREA));
      expect(body, url).not.toMatch(
        /"key"|correctItemId|correctItemIds|correctOrder|correctMatches|acceptableAnswers|areaColor|areaId/,
      );
    }
    const events = JSON.stringify(await outbox().find({}).toArray());
    expect(events).not.toContain(CANARY);
    expect(events.toLowerCase()).not.toContain(AREA);
    expect(log.raw()).not.toContain(CANARY);
    expect(log.raw().toLowerCase()).not.toContain(AREA);
  });
});

// ------------------------------------------------------------------------------------ access in detail and list

describe('read access: detail and list agree (D7, QZ-039, QZ-040, QZ-042, R49)', () => {
  it('D7/QZ-040: a student sees a published quiz without chapter or of a readable chapter; a draft or a hidden chapter is 404', async () => {
    const draft = await createQuiz({ name: 'Koncept' });
    const free = await createQuiz({ name: 'Bez kapitoly' });
    const inCh = await createQuiz({ name: 'V kapitole', chapterId: 'ch-1' });
    const hidden = await createQuiz({ name: 'Skrytý', chapterId: 'ch-hidden' });
    for (const q of [free, inCh, hidden]) expect((await publish(q.id, 1)).status).toBe(200);
    const status = async (id: string) => (await get(`/api/quizzes/${id}/summary`, bart)).status;
    expect(await status(draft.id)).toBe(404);
    expect(await status(free.id)).toBe(200);
    expect(await status(inCh.id)).toBe(200);
    expect(await status(hidden.id)).toBe(404);
    expect(await status(new ObjectId().toHexString())).toBe(404);
    const list = await get('/api/quizzes', bart);
    expect(list.body.elements.map((e: { name: string }) => e.name).sort()).toEqual(['Bez kapitoly', 'V kapitole']);
    expect(list.body.total).toBe(2);
    expectShape(S('QuickQuizPage'), list.body);
    expect((await get('/api/quizzes?state=draft', bart)).body).toMatchObject({ total: 0, elements: [] });
  });

  it('#1020: modelId lists the quizzes with a question on the model, by the same rules of who sees which', async () => {
    models.set('m-other', { name: 'Pánev', published: true, areas: modelAreas({ t1: [AREA] }) });
    const quizWith = async (name: string, over: Record<string, unknown> = {}, published = true) => {
      const q = await createQuiz({ name, questions: [texture()], ...over });
      if (published) expect((await publish(q.id, 1)).status).toBe(200);
      return q.id;
    };
    await quizWith('A bez kapitoly');
    await quizWith('B v kapitole', { chapterId: 'ch-1' });
    await quizWith('C skrytá kapitola', { chapterId: 'ch-hidden' });
    await quizWith('D koncept', {}, false);
    await quizWith('E jiný model', { questions: [texture('m-other')] });
    await quizWith('F bez modelu', { questions: [single()] });
    const names = (res: request.Response) => (res.body.elements as { name: string }[]).map((e) => e.name);

    const seen = await get('/api/quizzes?modelId=m-pub', bart);
    expect(seen.status).toBe(200);
    expectShape(S('QuickQuizPage'), seen.body);
    expect(names(seen)).toEqual(['A bez kapitoly', 'B v kapitole']);
    expect(seen.body.total).toBe(2);
    const second = await get('/api/quizzes?modelId=m-pub&size=1&page=1', bart);
    expect(second.body).toMatchObject({ total: 2, page: 1 });
    expect(names(second)).toEqual(['B v kapitole']);
    expect((await get('/api/quizzes?modelId=m-pub&size=1&page=2', bart)).body).toMatchObject({
      total: 2,
      elements: [],
    });
    for (const query of ['modelId=m-pub&state=draft', 'modelId=m-pub&chapterId=ch-hidden', 'modelId=m-none'])
      expect((await get(`/api/quizzes?${query}`, bart)).body, query).toMatchObject({ total: 0, elements: [] });
    expect((await get('/api/quizzes?modelId=m-pub&hasIssues=true', bart)).body).toMatchObject({ total: 0 });

    expect((await get('/api/quizzes?modelId=m-pub&modelId=m-other', bart)).body.total).toBe(3);
    expect(names(await get('/api/quizzes?modelId=m-pub', dana))).toEqual([
      'A bez kapitoly',
      'B v kapitole',
      'C skrytá kapitola',
      'D koncept',
    ]);
    const tooMany = Array.from({ length: 21 }, (_, i) => `modelId=m${i}`).join('&');
    const refused = await get(`/api/quizzes?${tooMany}`, bart);
    expect(refused.status).toBe(400);
    expectShape(PROBLEM, refused.body);
    models.delete('m-other');
  });

  it('QZ-039: every teacher sees all quizzes incl. foreign drafts; only the owner (and admin) edits', async () => {
    const q = await createQuiz({ name: 'Alicin koncept' });
    const list = await get('/api/quizzes', dana);
    expect(list.body.elements.map((e: { id: string }) => e.id)).toContain(q.id);
    const put = await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await dana())
      .send({ ...input(), version: 1 });
    expect(put.status).toBe(403);
    const admin = await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await carol())
      .send({ ...input({ name: 'Upraveno správcem' }), version: 1 });
    expect(admin.status, JSON.stringify(admin.body)).toBe(200);
  });

  it('QZ-054: a student is told the owner’s name only, without the creator’s', async () => {
    await get('/api/quizzes', alice);
    const q = await createQuiz();
    await publish(q.id, 1);
    await quizzes().updateOne({ _id: q.id }, { $set: { creatorName: 'Kdo Založil' } });
    const res = await get(`/api/quizzes/${q.id}/summary`, bart);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ creatorName: null, ownerId: 'alice' });
    expect(res.body).toHaveProperty('ownerName');
    expect(JSON.stringify(res.body)).not.toContain('Kdo Založil');
  });

  it('#1062, #1003: every reader of a quiz is told whose it is, its owner and the admin too', async () => {
    await get('/api/quizzes', alice);
    const q = await createQuiz();
    const ownerName = async (who: Who) => (await get(`/api/quizzes/${q.id}`, who)).body.ownerName as unknown;
    const theirs = await get(`/api/quizzes/${q.id}`, dana);
    expectShape(S('Quiz'), theirs.body);
    expect([await ownerName(dana), await ownerName(alice), await ownerName(carol)]).toEqual([
      'alice',
      'alice',
      'alice',
    ]);
    expect((await get(`/api/quizzes/${q.id}`, bart)).status).toBe(403);
    await quizzes().updateOne({ _id: q.id }, { $set: { ownerId: 'nikdo' } });
    expect(await ownerName(dana)).toBeNull();

    // The save conflict: only who may edit reaches it.
    await quizzes().updateOne({ _id: q.id }, { $set: { ownerId: 'alice' } });
    const put = (who: Who, version: number) =>
      who().then((headers) =>
        http()
          .put(`/api/quizzes/${q.id}`)
          .set(headers)
          .send({ ...input(), version }),
      );
    expect((await put(alice, 1)).status).toBe(200);
    expect((await put(alice, 1)).body.params).toEqual({ currentVersion: 2, savedBySelf: true });
    await get('/api/quizzes', carol);
    expect((await put(carol, 1)).body.params).toEqual({ currentVersion: 2, savedByName: 'alice' });
    expect((await put(dana, 1)).status).toBe(403);
  });

  it('#733: name, searchText and creatorName without diacritics, any case and spacing, literally', async () => {
    const named: Who = async () => ({
      Authorization: `Bearer ${await issuer.token({ sub: 'ondrej', roles: ['teacher'], claims: { name: SEARCHED_NAME } })}`,
    });
    const found = (await createQuiz({ name: SEARCHED_NAME }, named)).id;
    await createQuiz({ name: 'Pánev' });
    const list = async (query: Record<string, string>) => {
      const res = await get(`/api/quizzes?${new URLSearchParams(query)}`, alice);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.elements as { id: string }[]).map((e) => e.id);
    };
    for (const param of ['name', 'searchText', 'creatorName']) {
      for (const q of HITS) expect(await list({ [param]: q }), `${param}=${q}`).toEqual([found]);
      for (const q of MISSES) expect(await list({ [param]: q }), `${param}=${q}`).toEqual([]);
      for (const q of EMPTY_AFTER_FOLDING) expect(await list({ [param]: q }), `${param}=${q}`).toHaveLength(2);
    }
  });

  it('sortBy=creatorName orders the authors without regard to diacritics and case', async () => {
    for (const [i, name] of AUTHORS.entries())
      await createQuiz({ name: 'Kvíz' }, async () => ({
        Authorization: `Bearer ${await issuer.token({ sub: `autor-${i}`, roles: ['teacher'], claims: { name } })}`,
      }));
    for (const sortDir of ['asc', 'desc']) {
      const res = await get(`/api/quizzes?sortBy=creatorName&sortDir=${sortDir}`, alice);
      const names = (res.body.elements as { creatorName: string }[]).map((e) => e.creatorName);
      expect(sortDir === 'asc' ? names : names.reverse()).toEqual(AUTHORS_ASCENDING);
    }
  });

  it('QZ-042/SRC-009: filters by chapter, state, owner, author and name (literal, without case and diacritics); sort by author', async () => {
    await createQuiz({ name: 'Kvíz o Mozku', chapterId: 'ch-1' });
    await createQuiz({ name: 'a.b*c test' });
    await createQuiz({ name: 'Danin kvíz' }, dana);
    const names = async (q: string) =>
      ((await get(`/api/quizzes?${q}`, alice)).body.elements as { name: string }[]).map((e) => e.name).sort();
    expect(await names('chapterId=ch-1')).toEqual(['Kvíz o Mozku']);
    expect(await names('searchText=KVIZ%20O%20MOZ')).toEqual(['Kvíz o Mozku']);
    expect(await names('searchText=a.b*c')).toEqual(['a.b*c test']);
    expect(await names('searchText=a%2Bb')).toEqual([]);
    expect(await names('ownerId=dana')).toEqual(['Danin kvíz']);
    expect(await names('state=published')).toEqual([]);
    const sorted = await get('/api/quizzes?sortBy=creatorName&sortDir=desc', alice);
    expect(sorted.status).toBe(200);
    expect((await get('/api/quizzes?searchText=%00', alice)).status).toBe(400);
  });

  it('SRC-021 (#253): repeated creatorId and chapterId are an OR within the filter, AND across filters, at most 20', async () => {
    chapterNames.set('ch-2', 'Srdce');
    await createQuiz({ name: 'A Mozek', chapterId: 'ch-1' });
    await createQuiz({ name: 'B Srdce', chapterId: 'ch-2' });
    await createQuiz({ name: 'C bez kapitoly' });
    await createQuiz({ name: 'D Danin', chapterId: 'ch-2' }, dana);
    const names = async (q: string) =>
      ((await get(`/api/quizzes?${q}`, alice)).body.elements as { name: string }[]).map((e) => e.name).sort();
    expect(await names('chapterId=ch-1&chapterId=ch-2')).toEqual(['A Mozek', 'B Srdce', 'D Danin']);
    expect(await names('creatorId=alice&creatorId=dana')).toHaveLength(4);
    expect(await names('creatorId=dana&chapterId=ch-1&chapterId=ch-2')).toEqual(['D Danin']);
    const refused = await get(
      `/api/quizzes?${Array.from({ length: 21 }, (_, i) => `chapterId=c${i}`).join('&')}`,
      alice,
    );
    expect(refused.status).toBe(400);
    expect(refused.body.errors[0]).toMatchObject({ parameter: 'chapterId' });
  });
});

// -------------------------------------------------------------------------------------------------- publishing

describe('publishing (#58, QZ-034, R43, QZ-043)', () => {
  it('QZ-034: a draft model → 422 MODEL_NOT_PUBLISHED with { id, name } and pointer; once published → 200 published', async () => {
    const q = await createQuiz({ questions: [single(), texture('m-draft')] });
    const res = await publish(q.id, 1);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'MODEL_NOT_PUBLISHED',
      params: { models: [{ id: 'm-draft', name: 'Pánev koncept' }] },
      errors: [{ pointer: '/questions/1/modelId', code: 'MODEL_NOT_PUBLISHED' }],
    });
    expect((await quizzes().findOne({ _id: q.id }))!.state).toBe('draft');
    models.get('m-draft')!.published = true;
    const ok = await publish(q.id, 1);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ state: 'published', version: 2 });
    expectShape(S('QuickQuiz'), ok.body);
  });

  it('QZ-034/R43: an area gone from the CSV → AREA_NOT_FOUND; a deleted chapter → VALIDATION_FAILED CHAPTER_NOT_FOUND', async () => {
    const q = await createQuiz({ chapterId: 'ch-1' });
    models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
    const area = await publish(q.id, 1);
    expect(area.status).toBe(422);
    expect(area.body).toMatchObject({ code: 'AREA_NOT_FOUND', errors: [{ pointer: '/questions/5/key/areaId' }] });
    models.get('m-pub')!.areas = modelAreas({ t1: [AREA] });
    chapterNames.delete('ch-1');
    const chapter = await publish(q.id, 1);
    expect(chapter.status).toBe(422);
    expect(chapter.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ pointer: '/chapterId', code: 'CHAPTER_NOT_FOUND' }],
    });
  });

  it('QZ-034: updating a published quiz checks its models as publishing does; a stale publish is 409', async () => {
    const q = await createQuiz();
    expect((await publish(q.id, 1)).status).toBe(200);
    const res = await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await alice())
      .send({ ...input({ questions: [texture('m-draft')] }), version: 2 });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('MODEL_NOT_PUBLISHED');
    expect((await publish(q.id, 1)).status).toBe(409);
  });

  it('QZ-043: issues of the detail show a texture question that no longer matches its model', async () => {
    const q = await createQuiz();
    models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
    const res = await get(`/api/quizzes/${q.id}`, alice);
    expect(res.body.issues).toEqual([
      { pointer: '/questions/5/key/areaId', code: 'AREA_NOT_FOUND', params: { question: 6 } },
    ]);
    models.get('m-pub')!.published = false;
    const again = await get(`/api/quizzes/${q.id}/with-answers`, alice);
    expect(again.body.issues.map((i: { code: string }) => i.code)).toContain('MODEL_NOT_PUBLISHED');
  });

  it('#58: unpublish → draft, a student gets 404; a second unpublish changes nothing', async () => {
    const q = await createQuiz();
    await publish(q.id, 1);
    const res = await http()
      .post(`/api/quizzes/${q.id}/unpublish`)
      .set(await alice())
      .send({ version: 2 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ state: 'draft', version: 3 });
    expect((await get(`/api/quizzes/${q.id}/summary`, bart)).status).toBe(404);
    const again = await http()
      .post(`/api/quizzes/${q.id}/unpublish`)
      .set(await alice())
      .send({ version: 3 });
    expect(again.body.version).toBe(3);
  });
});

// ---------------------------------------------------------------------------- versions, delete, owner, events

describe('versions, delete and owner (QZ-033, QZ-041, QZ-030, QZ-044)', () => {
  it('QZ-033: a stale update → 409 VERSION_CONFLICT with currentVersion; the quiz and its key stay unchanged', async () => {
    const q = await createQuiz();
    const before = await quizzes().findOne({ _id: q.id });
    const res = await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await alice())
      .send({ ...input({ questions: [open(['jiná'])] }), version: 7 });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'VERSION_CONFLICT', params: { currentVersion: 1 } });
    expect(await quizzes().findOne({ _id: q.id })).toEqual(before);
  });

  it('QZ-041: delete checks the version; QuizDeleted carries last owner, modelIds and version + 1', async () => {
    const q = await createQuiz();
    expect(
      (
        await http()
          .delete(`/api/quizzes/${q.id}?version=3`)
          .set(await alice())
      ).status,
    ).toBe(409);
    expect(await quizzes().countDocuments()).toBe(1);
    expect(
      (
        await http()
          .delete(`/api/quizzes/${q.id}?version=1`)
          .set(await alice())
      ).status,
    ).toBe(204);
    expect(await quizzes().countDocuments()).toBe(0);
    const deleted = (await eventsOf(q.id)).find((e) => e.type === 'QuizDeleted');
    expect(deleted!.data).toEqual({
      quizId: q.id,
      name: 'Kvíz o Mozku',
      ownerId: 'alice',
      modelIds: ['m-pub'],
      version: 2,
    });
  });

  it('QZ-030/QZ-029: a missing quiz is 404 and nothing is audited as a success; a malformed id is 400', async () => {
    const id = new ObjectId().toHexString();
    const res = await http()
      .delete(`/api/quizzes/${id}?version=1`)
      .set(await alice());
    expect(res.status).toBe(404);
    expect(
      log
        .lines()
        .some(
          (l) => l['event.dataset'] === 'mish.audit' && l['mish.entity.id'] === id && l['event.outcome'] === 'success',
        ),
    ).toBe(false);
    expect((await get('/api/quizzes/bad$id', alice)).status).toBe(400);
  });

  it('QZ-044: the admin hands a quiz to a known teacher: only ownerId changes, audited owner-changed, QuizChanged', async () => {
    const q = await createQuiz();
    const res = await http()
      .put(`/api/quizzes/${q.id}/owner`)
      .set(await carol())
      .send({ ownerId: 'dana', version: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ownerId: 'dana', creatorId: 'alice', version: 2, updated: q.updated });
    expect((await eventsOf(q.id)).at(-1)).toMatchObject({ type: 'QuizChanged', data: { ownerId: 'dana', version: 2 } });
    expect(
      log
        .lines()
        .some(
          (l) =>
            l['event.dataset'] === 'mish.audit' &&
            l['event.action'] === 'owner-changed' &&
            l['mish.entity.id'] === q.id,
        ),
    ).toBe(true);
    expect((await get(`/api/quizzes/${q.id}/with-answers`, dana)).status).toBe(200);
    expect((await get(`/api/quizzes/${q.id}/with-answers`, alice)).status).toBe(403);
    owners.allow = false;
    const notTeacher = await http()
      .put(`/api/quizzes/${q.id}/owner`)
      .set(await carol())
      .send({ ownerId: 'bart', version: 2 });
    expect(notTeacher.status).toBe(422);
    expect(notTeacher.body.errors).toEqual([{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }]);
  });

  it('#951: a teacher with a subject of 255 characters owns and saves a quiz; 256 is refused', async () => {
    const sub = 't'.repeat(255);
    const q = await createQuiz();
    const hand = async (ownerId: string, version: number) =>
      http()
        .put(`/api/quizzes/${q.id}/owner`)
        .set(await carol())
        .send({ ownerId, version });
    expect((await hand('t'.repeat(256), 1)).status).toBe(400);
    expect((await hand(sub, 1)).status).toBe(200);
    const saved = await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await auth(sub, ['teacher']))
      .send({ ...input({ name: 'Znovu' }), version: 2 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({ ownerId: sub, version: 3 });
    const list = await get(`/api/quizzes?ownerId=${sub}`, () => auth(sub, ['teacher']));
    expect([list.status, list.body.total]).toEqual([200, 1]);
  });

  it('createQuiz with Idempotency-Key: a replay creates no second quiz', async () => {
    const a = await create({}, alice, { 'Idempotency-Key': 'test-key-1' });
    const b = await create({}, alice, { 'Idempotency-Key': 'test-key-1' });
    expect(b.status).toBe(201);
    expect(b.body.id).toBe(a.body.id);
    expect(await quizzes().countDocuments()).toBe(1);
  });
});

describe('events in the outbox, in the write’s transaction (AS-03, docs/events.md)', () => {
  it('create emits QuizChanged + QuizModelsChanged with ids and names only; publish adds QuizPublished', async () => {
    const q = await createQuiz({ chapterId: 'ch-1' });
    await publish(q.id, 1);
    const events = await eventsOf(q.id);
    expect(events.map((e) => [e.type, (e.data as { version: number }).version])).toEqual([
      ['QuizChanged', 1],
      ['QuizModelsChanged', 1],
      ['QuizChanged', 2],
      ['QuizModelsChanged', 2],
      ['QuizPublished', 2],
    ]);
    expect(events[0]!.data).toEqual({
      quizId: q.id,
      name: 'Kvíz o Mozku',
      state: 'draft',
      ownerId: 'alice',
      chapterId: 'ch-1',
      version: 1,
    });
    expect(events[1]!.data).toEqual({
      quizId: q.id,
      name: 'Kvíz o Mozku',
      state: 'draft',
      modelIds: ['m-pub'],
      version: 1,
    });
    expect(JSON.stringify(events)).not.toContain('Opakování lebky');
  });

  it('an update emits QuizModelsChanged only when models or name change', async () => {
    const q = await createQuiz();
    await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await alice())
      .send({ ...input({ description: 'Jiný popis' }), version: 1 });
    expect(
      (await eventsOf(q.id)).filter((e) => (e.data as { version: number }).version === 2).map((e) => e.type),
    ).toEqual(['QuizChanged']);
  });

  it('a rolled-back write leaves no event and no quiz', async () => {
    const publisher = app.get(DomainEventPublisher);
    const original = publisher.publish.bind(publisher);
    let calls = 0;
    const spy = vi.spyOn(publisher, 'publish').mockImplementation(async (session, event) => {
      calls++;
      const written = await original(session, event);
      if (calls === 2) throw new Error('boom after the first event was written');
      return written;
    });
    try {
      expect((await create()).status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(2);
    expect(await outbox().countDocuments()).toBe(0);
    expect(await quizzes().countDocuments()).toBe(0);
  });
});

// -------------------------------------------------------------------------------------------- ChapterDeleted

describe('ChapterDeleted detaches quizzes (QZ-031, CH-009, QZ-004, docs/events.md)', () => {
  const deliver = async (data: Record<string, unknown>, eventId = new ObjectId().toHexString()) => {
    const consumer = app.get(ChapterDeletedConsumer);
    const session = app.get<MongoClient>(KIT_MONGO).startSession();
    try {
      await session.withTransaction(() =>
        consumer.handle(
          {
            id: eventId,
            type: 'ChapterDeleted',
            version: 1,
            aggregate: { type: 'chapter', id: String(data['chapterId']) },
            data,
          } as never,
          session,
        ),
      );
    } finally {
      await session.endSession();
    }
  };

  it('QZ-031: every quiz of the chapter is detached exactly once (repeated delivery), stays valid and publishable', async () => {
    const a = await createQuiz({ chapterId: 'ch-1' });
    const b = await createQuiz({ chapterId: 'ch-1' });
    const other = await createQuiz();
    await deliver({ chapterId: 'ch-1', modelIds: [], version: 5 });
    await deliver({ chapterId: 'ch-1', modelIds: [], version: 5 });
    await deliver({ chapterId: 'ch-1', modelIds: [], version: 4 });
    for (const q of [a, b]) {
      const doc = await quizzes().findOne({ _id: q.id });
      expect(doc).toMatchObject({ chapterId: null, chapterName: null, version: 2 });
      const changed = (await eventsOf(q.id)).filter(
        (e) => e.type === 'QuizChanged' && (e.data as { version: number }).version === 2,
      );
      expect(changed).toHaveLength(1);
      expect(changed[0]!.data).toMatchObject({ chapterId: null });
    }
    expect((await quizzes().findOne({ _id: other.id }))!.version).toBe(1);
    expect((await publish(a.id, 2)).status).toBe(200);
  });

  it('QZ-046 (fail closed): deleting a hidden chapter unpublishes its published quizzes – a student gets 404 before and after', async () => {
    const q = await createQuiz({ chapterId: 'ch-hidden' });
    expect((await publish(q.id, 1)).status).toBe(200);
    const summary = async () => (await get(`/api/quizzes/${q.id}/summary`, bart)).status;
    expect(await summary()).toBe(404);
    await deliver({ chapterId: 'ch-hidden', modelIds: [], version: 3 });
    expect(await summary()).toBe(404);
    expect((await get('/api/quizzes', bart)).body.total).toBe(0);
    expect(await quizzes().findOne({ _id: q.id })).toMatchObject({ chapterId: null, state: 'draft', version: 3 });
    const v3 = (await eventsOf(q.id)).filter((e) => (e.data as { version: number }).version === 3);
    expect(v3.map((e) => e.type)).toEqual(['QuizChanged', 'QuizModelsChanged', 'QuizUnpublished']);
    expect(v3[0]!.data).toEqual({
      quizId: q.id,
      name: 'Kvíz o Mozku',
      state: 'draft',
      ownerId: 'alice',
      chapterId: null,
      version: 3,
    });
    expect(v3[1]!.data).toEqual({
      quizId: q.id,
      name: 'Kvíz o Mozku',
      state: 'draft',
      modelIds: ['m-pub'],
      version: 3,
    });
    // The owner re-publishes it deliberately (now without a chapter, Q11 A).
    expect((await publish(q.id, 3)).status).toBe(200);
    expect(await summary()).toBe(200);
  });

  it('QZ-031 tombstone: after the chapter is deleted, a save linking it is refused even if the chapter lookup still answers', async () => {
    await deliver({ chapterId: 'ch-1', modelIds: [], version: 2 });
    const res = await create({ chapterId: 'ch-1' });
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([{ pointer: '/chapterId', code: 'CHAPTER_NOT_FOUND' }]);
  });

  it('QZ-031: a blank chapter id does nothing', async () => {
    await createQuiz({ chapterId: 'ch-1' });
    await expect(deliver({ chapterId: ' ', modelIds: [], version: 2 })).rejects.toBeInstanceOf(MalformedEventError);
    expect(await t.db.collection(CHAPTER_GUARDS_COLLECTION).countDocuments({ deleted: true })).toBe(0);
  });
});

// -------------------------------------------------------------------------------------------- port for M3-5

describe('QuizzesPublicApi for assessment (M3-5 port, R43, R47, S1)', () => {
  const principal = (sub: string, roles: string[]): Principal =>
    ({ sub, roles: new Set(roles) }) as unknown as Principal;
  const port = () => app.get(QuizzesPublicApi);

  it('getQuizForAttempt: null for a draft or a hidden chapter (as getQuizSummary 404); the key and published models in memory', async () => {
    const q = await createQuiz({ chapterId: 'ch-1', maxAttempts: 2 });
    expect(await port().getQuizForAttempt(q.id, principal('bart', ['student']))).toBeNull();
    await publish(q.id, 1);
    const forAttempt = await port().getQuizForAttempt(q.id, principal('bart', ['student']));
    expect(forAttempt).toMatchObject({
      quizId: q.id,
      state: 'published',
      chapterAccess: true,
      chapterName: 'Mozek',
      ownerId: 'alice',
      version: 2,
      issues: [],
    });
    expect(forAttempt!.quiz.maxAttempts).toBe(2);
    expect(JSON.stringify(forAttempt!.quiz)).toContain(CANARY);
    expect(forAttempt!.models.get('m-pub')).toEqual({
      fileId: 'f-m-pub',
      version: 3,
      textures: [{ textureId: 't1', textureFileId: 'tf-1', isPrimary: true }],
      areas: modelAreas({ t1: [AREA, '#00ff00'] }),
    });
    const hidden = await createQuiz({ chapterId: 'ch-hidden' });
    await publish(hidden.id, 1);
    expect(await port().getQuizForAttempt(hidden.id, principal('bart', ['student']))).toBeNull();
    expect(await port().getQuizForAttempt('bad$', principal('bart', ['student']))).toBeNull();
  });

  it('getQuizForAttempt: an unpublished model is left out of models and reported in issues (QUIZ_NEEDS_REPAIR)', async () => {
    const q = await createQuiz();
    await publish(q.id, 1);
    models.get('m-pub')!.published = false;
    const forAttempt = await port().getQuizForAttempt(q.id, principal('bart', ['student']));
    expect(forAttempt!.models.size).toBe(0);
    expect(forAttempt!.issues.map((i) => i.code)).toEqual(['MODEL_NOT_PUBLISHED']);
  });

  it('#1058: dueDate: the stored date, null without one, undefined for a quiz that does not exist', async () => {
    const dated = await createQuiz({ dueAt: '2027-01-15T22:59:00.000Z' });
    const dateless = await createQuiz();
    expect(await port().dueDate(dated.id)).toEqual(new Date('2027-01-15T22:59:00.000Z'));
    expect(await port().dueDate(dateless.id)).toBeNull();
    expect(await port().dueDate('missing')).toBeUndefined();
    expect(await port().dueDate('bad$')).toBeUndefined();
  });

  it('quizFacts, showCorrectAnswers, getQuizSettings: no questions; deleted = absent', async () => {
    const q = await createQuiz({ showCorrectAnswers: true });
    const facts = await port().quizFacts(q.id, principal('bart', ['student']));
    expect(facts).toMatchObject({
      ownerId: 'alice',
      conditions: { published: false, draft: true, 'chapter-access': true },
    });
    expect(JSON.stringify(facts)).not.toContain(CANARY);
    expect(await port().showCorrectAnswers(q.id)).toBe(true);
    expect((await port().getQuizSettings([q.id, 'missing'])).get(q.id)).toEqual({
      name: 'Kvíz o Mozku',
      state: 'draft',
      ownerId: 'alice',
      chapterId: null,
      chapterName: null,
      showCorrectAnswers: true,
    });
    await http()
      .delete(`/api/quizzes/${q.id}?version=1`)
      .set(await alice());
    expect(await port().showCorrectAnswers(q.id)).toBeNull();
    expect((await port().getQuizSettings([q.id])).size).toBe(0);
    await expect(port().getQuizSettings(Array.from({ length: 1001 }, (_, i) => `q${i}`))).rejects.toThrow();
  });
});

// ------------------------------------------------------------------------------------------------- body limit

describe('1 MiB body of quiz writes (R42, QZ-035, gated bodyLimits)', () => {
  const big = (bytes: number) => input({ description: 'x'.repeat(bytes) });
  it('a teacher’s 900 kB body is read (422 for the description, not 413); over 1 MiB → 413', async () => {
    const ok = await http()
      .post('/api/quizzes')
      .set(await alice())
      .send(big(900_000));
    expect(ok.status).toBe(422);
    const tooBig = await http()
      .post('/api/quizzes')
      .set(await alice())
      .send(big(1_100_000));
    expect(tooBig.status).toBe(413);
  });
  it('anonymous → 401 and student → 403 with a 900 kB body: never parsed above the default limit', async () => {
    expect((await http().post('/api/quizzes').send(big(900_000))).status).toBe(401);
    expect(
      (
        await http()
          .post('/api/quizzes')
          .set(await bart())
          .send(big(900_000))
      ).status,
    ).toBe(403);
  });
});

// ------------------------------------------------------------------------------- hasIssues filter (QZ-047, QZ-049)

/** A model event as the relay hands it to the quizzes' consumer (in its own transaction; dedup by eventId is the relay's). */
async function modelEvent(type: string, modelId: string, version: number, data: Record<string, unknown> = {}) {
  const consumer = app.get(QuizModelChangedConsumer);
  const session = app.get<MongoClient>(KIT_MONGO).startSession();
  try {
    await session.withTransaction(() =>
      consumer.handle(
        {
          id: new ObjectId().toHexString(),
          type,
          version: 1,
          aggregate: { type: 'model', id: modelId },
          data: { modelId, name: 'Lebka', state: 'published', version, ownerId: 'alice', ...data },
        } as never,
        session,
      ),
    );
  } finally {
    await session.endSession();
  }
}
const stored = async (id: string) => (await quizzes().findOne({ _id: id }))?.issueCount;

describe('listQuizzes?hasIssues=true (QZ-047, QZ-049, R55, #63, #233)', () => {
  const issues = async (who: Who, query = '') => {
    const res = await get(`/api/quizzes?hasIssues=true${query}`, who);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as { total: number; page: number; elements: { id: string; issueCount?: number }[] };
  };
  /** alice: A (broken: texture area gone) and B (healthy, no models); dana: C (broken). The model event recomputes. */
  async function seed() {
    const a = await createQuiz({ name: 'Rozbitý A', questions: [single(), texture()] });
    const b = await createQuiz({ name: 'Zdravý B', questions: [single()] });
    const c = await createQuiz({ name: 'Rozbitý C', questions: [texture()] }, dana);
    models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
    await modelEvent('ModelChanged', 'm-pub', 2);
    return { a: a.id, b: b.id, c: c.id };
  }

  it('QZ-047: the teacher gets only own quizzes with a finding, with issueCount; a foreign broken quiz is not there', async () => {
    const { a, c } = await seed();
    const res = await issues(alice);
    expect(res.elements.map((e) => e.id)).toEqual([a]);
    expect(res.total).toBe(1);
    expect(res.elements[0]!.issueCount).toBe(1);
    expectShape(S('QuickQuiz'), res.elements[0]);
    // …while the plain list still shows her the foreign quiz (Q10 A), without its count.
    const plain = await get('/api/quizzes', alice);
    expect(plain.body.elements.map((e: { id: string }) => e.id)).toContain(c);
    expect(countsOf(plain.body)).toEqual({ [a]: 1 });
  });

  /** The rows of a list that carry `issueCount`, by quiz id. */
  const countsOf = (body: { elements: { id: string; issueCount?: number }[] }) =>
    Object.fromEntries(body.elements.filter((e) => 'issueCount' in e).map((e) => [e.id, e.issueCount]));

  // QZ-047: the plain list tells the count only to those of quiz.list-issues – the owner who is a teacher and the admin.
  it.each([
    ['the owner (alice, teacher)', alice, ['a']],
    ['another owner (dana, teacher)', dana, ['c']],
    ['a teacher who owns neither', () => auth('erin', ['teacher']), []],
    ['the admin', carol, ['a', 'c']],
    ['a student', bart, []],
    ['an owner who is no teacher any more', () => auth('alice', ['student']), []],
  ] as const)('QZ-047: the plain list carries issueCount for %s', async (_, who, expected) => {
    const ids = await seed();
    // Published, so that a student sees the rows at all.
    await quizzes().updateMany({}, { $set: { state: 'published' } });
    const res = await get('/api/quizzes?sortBy=name', who);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(3);
    expect(countsOf(res.body)).toEqual(Object.fromEntries(expected.map((k) => [ids[k], 1])));
    for (const e of res.body.elements) expectShape(S('QuickQuiz'), e);
  });

  it('QZ-047: a quiz without a finding carries no issueCount, and the count of others shows nowhere else', async () => {
    const { a, b } = await seed();
    const res = await get('/api/quizzes', alice);
    expect(res.body.elements.find((e: { id: string }) => e.id === b)).not.toHaveProperty('issueCount');
    await quizzes().updateOne({ _id: a }, { $set: { state: 'published' } });
    expect((await get(`/api/quizzes/${a}/summary`, bart)).body).not.toHaveProperty('issueCount');
  });

  it('QZ-047: the list cannot be sorted by the count', async () => {
    await seed();
    const res = await get('/api/quizzes?sortBy=issueCount', bart);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ parameter: 'sortBy' }] });
  });

  it('QZ-047: the admin gets every quiz with a finding, the student an empty page (200, not 403)', async () => {
    const { a, c } = await seed();
    expect((await issues(carol)).elements.map((e) => e.id).sort()).toEqual([a, c].sort());
    expect(await issues(bart)).toEqual({ total: 0, page: 0, elements: [] });
  });

  it('QZ-049: the count is stored – a model change shows only after its event; it equals the detail (QZ-043)', async () => {
    const a = (await createQuiz({ name: 'Rozbitý A', questions: [single(), texture()] })).id;
    expect(await stored(a)).toBe(0);
    models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
    // The detail reads the models synchronously; the list reads the projection, which the consumer has not updated yet.
    expect((await get(`/api/quizzes/${a}`, alice)).body.issues).toHaveLength(1);
    expect((await issues(alice)).total).toBe(0);
    await modelEvent('ModelChanged', 'm-pub', 2);
    expect(await stored(a)).toBe(1);
    expect((await issues(alice)).elements.map((e) => e.id)).toEqual([a]);
    // Fixed in the model → the next event clears it.
    models.get('m-pub')!.areas = modelAreas({ t1: [AREA] });
    await modelEvent('ModelChanged', 'm-pub', 3);
    expect(await stored(a)).toBe(0);
    expect((await issues(alice)).elements).toEqual([]);
    // Unpublishing the model is a finding of the detail too (MODEL_NOT_PUBLISHED, R43): the consumer hears it.
    models.get('m-pub')!.published = false;
    await modelEvent('ModelUnpublished', 'm-pub', 4);
    const res = await issues(alice);
    expect(res.elements.map((e) => e.id)).toEqual([a]);
    expect(res.elements[0]!.issueCount).toBe((await get(`/api/quizzes/${a}`, alice)).body.issues.length);
    models.get('m-pub')!.published = true;
    await modelEvent('ModelPublished', 'm-pub', 5);
    expect(await stored(a)).toBe(0);
  });

  it('QZ-049: a deleted model (ModelDeleted) leaves its quizzes with MODEL_NOT_FOUND counted', async () => {
    const a = (await createQuiz({ questions: [texture(), texture()] })).id;
    models.delete('m-pub');
    await modelEvent('ModelDeleted', 'm-pub', 7);
    expect(await stored(a)).toBe(2);
  });

  it('QZ-049: ordered by the model version – an older or repeated event changes nothing, other models are not touched', async () => {
    const a = (await createQuiz({ questions: [texture()] })).id;
    const other = (await createQuiz({ questions: [texture('m-draft')] })).id;
    models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
    await modelEvent('ModelChanged', 'm-pub', 5);
    expect(await stored(a)).toBe(1);
    const sync = (await quizzes().findOne({ _id: a }))?.issueSync;
    // The model is fixed meanwhile, but an older (4) or the same (5) version arrives late: no recomputation.
    models.get('m-pub')!.areas = modelAreas({ t1: [AREA] });
    await modelEvent('ModelChanged', 'm-pub', 4);
    await modelEvent('ModelChanged', 'm-pub', 5);
    expect(await stored(a)).toBe(1);
    expect((await quizzes().findOne({ _id: a }))?.issueSync).toBe(sync);
    await modelEvent('ModelChanged', 'm-pub', 6);
    expect(await stored(a)).toBe(0);
    // A quiz over another model is not read nor written by m-pub's events; its own version never changes either.
    // (m-draft is not published: its quiz has one finding from its own write, MODEL_NOT_PUBLISHED.)
    expect(await quizzes().findOne({ _id: other })).toMatchObject({ issueCount: 1, version: 1 });
    expect((await quizzes().findOne({ _id: other }))?.issueSync).toBeUndefined();
    expect((await quizzes().findOne({ _id: a }))?.version).toBe(1);
  });

  it('QZ-049: a malformed event is refused (never retried forever), nothing is written', async () => {
    const a = (await createQuiz({ questions: [texture()] })).id;
    models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
    const consumer = app.get(QuizModelChangedConsumer);
    for (const data of [{ modelId: 'm-pub' }, { modelId: '', version: 2 }, { modelId: 'm-pub', version: 0 }, null]) {
      const session = app.get<MongoClient>(KIT_MONGO).startSession();
      try {
        await expect(
          session.withTransaction(() =>
            consumer.handle({ id: 'e', type: 'ModelChanged', version: 1, data } as never, session),
          ),
        ).rejects.toBeInstanceOf(MalformedEventError);
      } finally {
        await session.endSession();
      }
    }
    expect(await stored(a)).toBe(0);
  });

  it('QZ-049: the quiz’s own write recomputes – fixing the question clears the count without any model event', async () => {
    const a = await createQuiz({ name: 'Rozbitý A', questions: [texture()] });
    models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
    await modelEvent('ModelChanged', 'm-pub', 2);
    expect(await stored(a.id)).toBe(1);
    const fixed = await http()
      .put(`/api/quizzes/${a.id}`)
      .set(await alice())
      .send({ ...input({ name: 'Rozbitý A', questions: [single()] }), version: 1 });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    expect(await stored(a.id)).toBe(0);
    // A draft over a draft model saves (R43) and is counted at once by its own write (MODEL_NOT_PUBLISHED, as the detail).
    const d = await createQuiz({ name: 'Nad konceptem', questions: [texture('m-draft')] });
    expect(await stored(d.id)).toBe(1);
    expect((await get(`/api/quizzes/${d.id}`, alice)).body.issues).toHaveLength(1);
    const c = await createQuiz({ name: 'Nemodelový', questions: [single()] });
    expect(await stored(c.id)).toBe(0);
  });

  it('QZ-049: 250 broken quizzes → total 250, real paging over them (no scan limit), other filters still apply', async () => {
    const parsed = parseQuiz(input({ questions: [texture()] }) as never, { makeId: makeItemId });
    if (!parsed.ok) throw new Error('fixture invalid');
    const now = Date.now();
    const docs: QuizDocument[] = Array.from({ length: 260 }, (_, i) => ({
      _id: `bulk-${String(i).padStart(3, '0')}`,
      name: `Rozbitý ${String(i).padStart(3, '0')}`,
      nameKey: `rozbity ${String(i).padStart(3, '0')}`,
      description: '',
      chapterId: null,
      chapterName: null,
      timeLimit: 10,
      maxAttempts: null,
      showCorrectAnswers: false,
      questions: [...parsed.quiz.questions],
      modelIds: ['m-pub'],
      questionCount: 1,
      maxScore: 1,
      hasTextureQuestion: true,
      state: i < 250 ? 'draft' : 'published',
      // 250 of alice's, 10 of dana's
      ownerId: i < 250 ? 'alice' : 'dana',
      creatorId: 'alice',
      creatorName: null,
      creatorNameKey: '',
      created: new Date(now - i * 1000),
      updated: new Date(now - i * 1000),
      version: 1,
      issueCount: 0,
    }));
    await quizzes().insertMany(docs);
    models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
    await modelEvent('ModelChanged', 'm-pub', 2);
    const first = await issues(alice, '&size=100&sortBy=name&sortDir=asc');
    expect(first.total).toBe(250);
    expect(first.elements).toHaveLength(100);
    const last = await issues(alice, '&size=100&page=2&sortBy=name&sortDir=asc');
    expect(last.total).toBe(250);
    expect(last.elements).toHaveLength(50);
    expect(last.elements.at(-1)!.id).toBe('bulk-249');
    const all = new Set<string>();
    for (let page = 0; page < 3; page++)
      for (const e of (await issues(alice, `&size=100&page=${page}&sortBy=name&sortDir=asc`)).elements) all.add(e.id);
    expect(all.size).toBe(250);
    expect((await issues(carol, '&size=5')).total).toBe(260);
    expect((await issues(carol, '&state=published')).total).toBe(10);
    expect((await issues(alice, '&name=rozbity 007')).elements.map((e) => e.id)).toEqual(['bulk-007']);
  });

  it('QZ-047: hasIssues=false is the plain list; any other value is 400 REQUEST_INVALID', async () => {
    const { b } = await seed();
    const plain = await get('/api/quizzes?hasIssues=false', alice);
    expect(plain.status).toBe(200);
    expect(plain.body.elements.map((e: { id: string }) => e.id)).toContain(b);
    expect(plain.body).toEqual((await get('/api/quizzes', alice)).body);
    const bad = await get('/api/quizzes?hasIssues=maybe', alice);
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ parameter: 'hasIssues' }] });
  });

  it('QZ-049: listing reads only the projection (no call to models), and the answer key is not in the rows', async () => {
    await seed();
    const spy = vi.spyOn(fakeModels, 'getAreas');
    const res = await issues(alice);
    expect(res.elements).toHaveLength(1);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    expect(JSON.stringify(await issues(carol))).not.toMatch(/correctItemId|areaId|issueSync/);
  });
});
// --------------------------------------------------------------------------------------------- generated matrix cells

const QUIZ_OPS = [
  'listQuizzes',
  'createQuiz',
  'getQuiz',
  'updateQuiz',
  'deleteQuiz',
  'getQuizSummary',
  'getQuizWithAnswers',
  'publishQuiz',
  'unpublishQuiz',
  'changeQuizOwner',
  'listQuizTimeExceptions',
  'setQuizTimeException',
  'deleteQuizTimeException',
];
const cases = QUIZ_OPS.flatMap((op) => cellCases(matrix, op, { complementary: [['published', 'draft']] }));

/** Seeds quiz q-1 with the case's facts: owner, state, chapter-access (no chapter = true, `ch-hidden` = false). */
async function seedCase(c: CellCase, sub: string): Promise<void> {
  const facts = c.resource(sub);
  const conditions = facts.conditions ?? {};
  const owned = facts.ownerId === sub;
  // quiz.list-issues (QZ-047): q-1 has a texture question whose area is gone from the model, so it has one finding.
  const broken = c.action === 'quiz.list-issues';
  if (broken) models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
  const parsed = parseQuiz(input({ questions: [broken ? texture() : single()] }) as never, { makeId: makeItemId });
  if (!parsed.ok) throw new Error('fixture invalid');
  const now = new Date();
  const chapterId = conditions['chapter-access'] === false ? 'ch-hidden' : null;
  await quizzes().insertOne({
    _id: 'q-1',
    name: 'Kvíz',
    nameKey: 'kviz',
    description: 'Popis',
    chapterId,
    chapterName: chapterId === null ? null : 'Skrytá',
    timeLimit: 10,
    maxAttempts: null,
    showCorrectAnswers: false,
    questions: [...parsed.quiz.questions],
    modelIds: broken ? ['m-pub'] : [],
    questionCount: 1,
    maxScore: 1,
    hasTextureQuestion: broken,
    state: conditions['published'] === true ? 'published' : 'draft',
    ownerId: owned ? sub : 'someone-else',
    creatorId: owned ? sub : 'someone-else',
    creatorName: null,
    creatorNameKey: '',
    created: now,
    updated: now,
    version: 1,
    // QZ-049: the stored projection the hasIssues list reads (what the model event would have written).
    issueCount: broken ? 1 : 0,
  });
}

async function callCase(c: CellCase) {
  const sub = `${c.role}-sub`;
  await seedCase(c, sub);
  const headers = await auth(sub, [c.role]);
  const before = await quizzes().findOne({ _id: 'q-1' });
  const base = '/api/quizzes/q-1';
  if (c.operationId === 'deleteQuizTimeException') {
    const entry = { id: 'x-1', target: { type: 'user' as const, userId: 'bart' }, allowance: 'x2' as const };
    await t.db
      .collection<TimeExceptionsDocument>(TIME_EXCEPTIONS_COLLECTION)
      .insertOne({ _id: 'q-1', entries: [entry] });
  }
  const res = await (() => {
    switch (c.operationId) {
      case 'listQuizTimeExceptions':
        return http().get(`${base}/time-exceptions`).set(headers);
      case 'setQuizTimeException':
        return http()
          .put(`${base}/time-exceptions`)
          .set(headers)
          .send({ target: { type: 'user', userId: 'bart' }, allowance: 'x2' });
      case 'deleteQuizTimeException':
        return http().delete(`${base}/time-exceptions/x-1`).set(headers);
      case 'listQuizzes':
        // The cells of quiz.list-issues are the cells of the hasIssues=true filter (QZ-047); the others of the plain list.
        return http()
          .get(c.action === 'quiz.list-issues' ? '/api/quizzes?hasIssues=true' : '/api/quizzes')
          .set(headers);
      case 'createQuiz':
        return http()
          .post('/api/quizzes')
          .set(headers)
          .send(input({ questions: [single()] }));
      case 'getQuiz':
        return http().get(base).set(headers);
      case 'getQuizSummary':
        return http().get(`${base}/summary`).set(headers);
      case 'getQuizWithAnswers':
        return http().get(`${base}/with-answers`).set(headers);
      case 'updateQuiz':
        return http()
          .put(base)
          .set(headers)
          .send({ ...input({ questions: [single()] }), version: 1 });
      case 'deleteQuiz':
        return http().delete(`${base}?version=1`).set(headers);
      case 'publishQuiz':
        return http().post(`${base}/publish`).set(headers).send({ version: 1 });
      case 'unpublishQuiz':
        return http().post(`${base}/unpublish`).set(headers).send({ version: 1 });
      case 'changeQuizOwner':
        return http().put(`${base}/owner`).set(headers).send({ ownerId: 'dana', version: 1 });
      default:
        throw new Error(`no call for ${c.operationId}`);
    }
  })();
  return { before, res };
}

describe('own write vs model event, concurrently (QZ-049)', () => {
  // The write read the areas before the model changed, and the consumer of that change runs while the write's
  // transaction is still open. Without a common document they both commit and the stored count stays wrong for good;
  // the write touches the per-model guard first, so one of them conflicts and retries.
  async function race(write: () => Promise<{ id: string }>) {
    const gate = gateAreas(fakeModels, 'issueCount');
    try {
      const pending = write();
      await gate.reached;
      // The area of the question (AREA) is gone.
      models.get('m-pub')!.areas = modelAreas({ t1: ['#00ff00'] });
      const event = modelEvent('ModelChanged', 'm-pub', 2);
      await settledWithin(event, 1500);
      gate.release();
      const quiz = await pending;
      await event;
      const detail = (await get(`/api/quizzes/${quiz.id}`, alice)).body.issues.length;
      expect(detail).toBe(1);
      expect(await stored(quiz.id)).toBe(detail);
      expect((await get('/api/quizzes?hasIssues=true', alice)).body.total).toBe(1);
    } finally {
      gate.restore();
    }
  }

  it('a quiz created over the model while its ModelChanged is consumed ends with the count of the detail', async () => {
    await race(() => createQuiz({ questions: [texture()] }));
  });

  it('a quiz updated to use the model while its ModelChanged is consumed ends with the count of the detail', async () => {
    const q = await createQuiz({ questions: [single()] });
    expect(await stored(q.id)).toBe(0);
    await race(async () => {
      const res = await http()
        .put(`/api/quizzes/${q.id}`)
        .set(await alice())
        .send(input({ version: 1, questions: [texture()] }));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body as { id: string };
    });
  });

  it('the write leaves the guard of every model it uses touched, without a version (the consumer still applies)', async () => {
    await createQuiz({ questions: [texture('m-pub'), texture('m-draft')] });
    const guards = await t.db.collection(QUIZ_ISSUE_MODELS_COLLECTION).find().sort({ _id: 1 }).toArray();
    expect(guards.map((g) => g._id)).toEqual(['m-draft', 'm-pub']);
    expect(guards.every((g) => g['version'] === undefined)).toBe(true);
  });
});

describe('quizzes: every matrix cell over HTTP (generated)', () => {
  it.each(
    cases.filter((c) => c.shadowedBy === undefined && c.action !== 'quiz.list-issues').map((c) => [c.name, c] as const),
  )('%s', async (_, c) => {
    const { before, res } = await callCase(c);
    if (c.operationId === 'listQuizzes') {
      expect(res.status).toBe(200);
      const ids = (res.body.elements as { id: string }[]).map((e) => e.id);
      expect(ids.includes('q-1')).toBe(c.expected.allowed);
      expect(res.body.total).toBe(c.expected.allowed ? 1 : 0);
      return;
    }
    if (c.expected.allowed) {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    expect(res.status).toBe(c.expected.status);
    const roleGate = requiredRoles(matrix, c.operationId);
    const code =
      roleGate.length > 0 && !roleGate.includes(c.role)
        ? 'ROLE_REQUIRED'
        : c.expected.status === 404
          ? 'NOT_FOUND'
          : 'NOT_PERMITTED';
    expect(res.body.code).toBe(code);
    // A refused call changes nothing (AUTH-011) and never carries the key.
    expect(await quizzes().findOne({ _id: 'q-1' })).toEqual(before);
    expect(JSON.stringify(res.body)).not.toContain('correctItemId');
  });

  // quiz.list-issues (QZ-047): the filter lists a broken quiz only where the cell of THIS action allows it. Another action
  // of the operation (a teacher reads every quiz, Q10 A) does not widen it, so shadowed cases are checked too: the
  // quiz is in the plain list (read-others) but not in `hasIssues=true`.
  it.each(cases.filter((c) => c.action === 'quiz.list-issues').map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const { res } = await callCase(c);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const rows = res.body.elements as { id: string; issueCount?: number }[];
    expect(rows.some((e) => e.id === 'q-1')).toBe(c.expected.allowed);
    expect(res.body.total).toBe(c.expected.allowed ? 1 : 0);
    if (c.expected.allowed) expect(rows[0]!.issueCount).toBe(1);
  });

  it.each(
    cases
      .filter((c) => c.shadowedBy !== undefined && c.action !== 'quiz.list-issues')
      .map((c) => [`${c.name} → allowed by ${c.shadowedBy}`, c] as const),
  )('%s', async (_, c) => {
    const { res } = await callCase(c);
    if (c.operationId === 'listQuizzes') {
      // The cell of quiz.list-issues is no cell of the plain list (#955): the row is there only if the summary opens it.
      const ids = (res.body.elements as { id: string }[]).map((e) => e.id);
      expect(ids.includes('q-1')).toBe(c.shadowedBy !== 'quiz.list-issues');
    } else {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    }
  });

  it('the generated cases cover every quiz operation of the contract that has a route (not planned)', () => {
    const contract = parse(fs.readFileSync(path.join(repoRoot, 'docs/api/quiz.yaml'), 'utf8')) as {
      paths: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string }>>;
    };
    // x-mish-status: planned = no route yet (ADR 0007); app.test.ts pins that no route serves a planned operation.
    const ids = Object.values(contract.paths).flatMap((p) =>
      Object.values(p)
        .filter((o) => o['x-mish-status'] !== 'planned')
        .map((o) => o.operationId)
        .filter((id): id is string => typeof id === 'string'),
    );
    expect([...ids].sort()).toEqual([...QUIZ_OPS].sort());
  });

  // quiz.take, quiz.try-own and quiz.try-others are routes of assessment; their cells, every role, are generated in
  // assessment/results.test.ts.
  it('covers every cell of quiz.* except those served by assessment (M3-5)', () => {
    const covered = new Set(cases.map((c) => `${c.action}/${c.role}`));
    // Actions not served yet (ADR 0007 „Kontrakty dopředu“): no operations (contractGap) or only operations marked
    // x-mish-status: planned in the contract; the implementing item adds their routes and cases here. Every contract
    // file counts: an action of this object may cover an operation of another module (ADR 0008: chapter.read-reach
    // and quiz.read-study-impact are served by analytics.yaml).
    const apiDir = path.join(repoRoot, 'docs/api');
    const planned = new Set(
      fs
        .readdirSync(apiDir)
        .filter((f) => f.endsWith('.yaml'))
        .flatMap((f) => {
          const contract = parse(fs.readFileSync(path.join(apiDir, f), 'utf8')) as {
            paths?: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string }>>;
          };
          return Object.values(contract.paths ?? {}).flatMap((p) =>
            Object.values(p)
              .filter((o) => o['x-mish-status'] === 'planned')
              .map((o) => o.operationId),
          );
        }),
    );
    const assessment = new Set(['quiz.take', 'quiz.try-own', 'quiz.try-others']);
    const served = (a: string) => (matrix.actions.get(a)?.operations ?? []).some((op) => !planned.has(op));
    const actions = [...matrix.actions.keys()].filter(
      (a) => a.startsWith('quiz.') && !assessment.has(a) && a !== 'quiz.read-study-impact' && served(a),
    );
    // quiz.read-study-impact is served by analytics.yaml (AN-5); its generated cells are in analytics/teacher.test.ts.
    expect(actions.length).toBeGreaterThan(10);
    for (const a of actions) for (const r of ['student', 'teacher', 'admin']) expect(covered).toContain(`${a}/${r}`);
  });

  it('anonymous gets 401 on every quizzes route (AUTH-017)', async () => {
    for (const r of [
      http().get('/api/quizzes'),
      http().post('/api/quizzes').send(input()),
      http().get('/api/quizzes/q-1'),
      http().get('/api/quizzes/q-1/summary'),
      http().get('/api/quizzes/q-1/with-answers'),
      http().put('/api/quizzes/q-1').send({}),
      http().delete('/api/quizzes/q-1?version=1'),
      http().post('/api/quizzes/q-1/publish').send({ version: 1 }),
      http().post('/api/quizzes/q-1/unpublish').send({ version: 1 }),
      http().put('/api/quizzes/q-1/owner').send({}),
    ]) {
      expect((await r).status).toBe(401);
    }
  });

  it('AUTH-021: a non-owner teacher with a malformed body gets 403, not 400', async () => {
    const q = await createQuiz();
    const res = await http()
      .put(`/api/quizzes/${q.id}`)
      .set(await dana())
      .send({ nonsense: true });
    expect(res.status).toBe(403);
  });
});

// ------------------------------------------------------------------------------------------------- index migration

describe('index migration of the quizzes collections', () => {
  it('creates the list indexes and the quiz usage tombstone TTL; a second run applies nothing', async () => {
    const db = await testDatabase(inject('mongoUrl'));
    try {
      const applied = await runMigrations({ url: db.url });
      expect(applied).toContain('20261130000000-quizzes-indexes.cjs');
      const names = (await db.db.collection(QUIZZES_COLLECTION).indexes()).map((i) => i.name);
      expect(names).toEqual(
        expect.arrayContaining(['state_nameKey', 'ownerId_updated', 'chapterId', 'nameKey', 'updated', 'created']),
      );
      const ttl = (await db.db.collection('models_usage_quizzes').indexes()).find((i) => i.name === 'tombstone_ttl');
      expect(ttl?.expireAfterSeconds).toBe(0);
      expect(await runMigrations({ url: db.url })).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

describe('deleteQuiz is refused over another version than the one the guard decided on (R105)', () => {
  it('the owner changes after the load → the previous owner’s delete over the new version is 409, the quiz stays', async () => {
    const q = await createQuiz();
    const admin = await carol();
    afterNextRead(app.get(QuizzesService), async () => {
      const moved = await http().put(`/api/quizzes/${q.id}/owner`).set(admin).send({ ownerId: 'dana', version: 1 });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    });
    const res = await http()
      .delete(`/api/quizzes/${q.id}?version=2`)
      .set(await alice());
    expect([res.status, res.body.code, res.body.params]).toEqual([409, 'VERSION_CONFLICT', { currentVersion: 2 }]);
    expect(await quizzes().findOne({ _id: q.id })).toMatchObject({ ownerId: 'dana' });
    expect((await eventsOf(q.id)).map((e) => e.type)).not.toContain('QuizDeleted');
  });
});

describe('unpublishQuiz is refused over another version than the one the guard decided on (R105)', () => {
  it('the owner changes after the load → the previous owner’s unpublish over the new version is 409', async () => {
    const q = await createQuiz();
    const owner = await alice();
    const published = await http().post(`/api/quizzes/${q.id}/publish`).set(owner).send({ version: 1 });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    const admin = await carol();
    afterNextRead(app.get(QuizzesService), async () => {
      const moved = await http().put(`/api/quizzes/${q.id}/owner`).set(admin).send({ ownerId: 'dana', version: 2 });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    });
    const res = await http().post(`/api/quizzes/${q.id}/unpublish`).set(owner).send({ version: 3 });
    expect([res.status, res.body.code, res.body.params]).toEqual([409, 'VERSION_CONFLICT', { currentVersion: 3 }]);
    expect(await quizzes().findOne({ _id: q.id })).toMatchObject({ ownerId: 'dana', state: 'published', version: 3 });
    expect((await eventsOf(q.id)).map((e) => e.type)).not.toContain('QuizUnpublished');
  });
});

// ------------------------------------------------------------------------------- the plain list vs the summary

describe('the plain list is what getQuizSummary answers (#955)', () => {
  const ME = 'me-sub';
  const OWNERS = { mine: ME, foreign: 'someone-else', nobody: null };
  // 'ch-gone' is not there any more (deleted, its event not consumed yet): nobody reads it.
  const CHAPTERS = { none: null, readable: 'ch-1', hidden: 'ch-hidden', deleted: 'ch-gone' };
  const ROLE_SETS = {
    student: ['student'],
    teacher: ['student', 'teacher'],
    'admin without teacher': ['student', 'admin'],
    'admin and teacher': ['student', 'teacher', 'admin'],
  };
  const ids: string[] = [];

  /** Every state × owner × chapter × with and without a finding. */
  async function seed(): Promise<void> {
    ids.length = 0;
    const docs: QuizDocument[] = [];
    for (const state of ['draft', 'published'] as const)
      for (const [owner, ownerId] of Object.entries(OWNERS))
        for (const [chapter, chapterId] of Object.entries(CHAPTERS))
          for (const issueCount of [0, 1]) {
            const _id = new ObjectId().toHexString();
            const name = `${state} ${owner} ${chapter} ${issueCount}`;
            const now = new Date();
            ids.push(_id);
            docs.push({
              _id,
              name,
              nameKey: name,
              description: '',
              chapterId,
              chapterName: chapterId === null ? null : 'Kapitola',
              timeLimit: 10,
              maxAttempts: null,
              showCorrectAnswers: false,
              questions: [],
              modelIds: [],
              questionCount: 1,
              maxScore: 1,
              hasTextureQuestion: false,
              state,
              ownerId,
              creatorId: ownerId ?? 'gone',
              creatorName: null,
              creatorNameKey: '',
              created: now,
              updated: now,
              version: 1,
              issueCount,
            });
          }
    await quizzes().insertMany(docs);
  }

  /** All pages of the list; every page reports the same total, which is the number of rows of all pages. */
  async function listed(who: Who, query: string): Promise<string[]> {
    const rows: string[] = [];
    let total = -1;
    for (let page = 0; total < 0 || page * 5 < total; page++) {
      const res = await get(`/api/quizzes?size=5&page=${page}&sortBy=name&${query}`, who);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      if (total >= 0) expect(res.body.total).toBe(total);
      total = res.body.total as number;
      rows.push(...(res.body.elements as { id: string }[]).map((e) => e.id));
    }
    expect(rows).toHaveLength(total);
    return rows.sort();
  }

  async function openable(who: Who): Promise<{ id: string; name: string; state: string }[]> {
    const headers = await who();
    const answers = await Promise.all(ids.map((id) => http().get(`/api/quizzes/${id}/summary`).set(headers)));
    for (const res of answers) expect([200, 403, 404]).toContain(res.status);
    return answers.filter((res) => res.status === 200).map((res) => res.body as never);
  }

  it.each(Object.entries(ROLE_SETS))('%s: rows, total, pages, state and search', async (_, roles) => {
    await seed();
    const who: Who = () => auth(ME, roles);
    const expected = await openable(who);
    const sorted = (rows: { id: string }[]) => rows.map((r) => r.id).sort();
    expect(await listed(who, '')).toEqual(sorted(expected));
    for (const state of ['draft', 'published'])
      expect(await listed(who, `state=${state}`)).toEqual(sorted(expected.filter((r) => r.state === state)));
    expect(await listed(who, 'searchText=mine')).toEqual(sorted(expected.filter((r) => r.name.includes('mine'))));
    expect(await listed(who, 'hasIssues=false')).toEqual(sorted(expected));
  });

  const summaryStatus = async (who: Who, name: string) => {
    const doc = await quizzes().findOne({ name });
    return (await get(`/api/quizzes/${doc!._id}/summary`, who)).status;
  };
  const adminOnly: Who = () => auth(ME, ROLE_SETS['admin without teacher']);

  it('an admin without the teacher role opens the summary of her own quiz, and the list carries it', async () => {
    await seed();
    expect((await openable(adminOnly)).map((r) => r.id).sort()).toEqual([...ids].sort());
    expect(await listed(adminOnly, '')).toEqual([...ids].sort());
    for (const name of ['draft mine none 0', 'published mine hidden 0', 'published mine deleted 0'])
      expect(await summaryStatus(adminOnly, name), name).toBe(200);
    expect(await summaryStatus(adminOnly, 'draft foreign none 0')).toBe(200);
  });

  it('a teacher who is not the owner, a student who is: the cell of the admin gives them nothing', async () => {
    await seed();
    const student: Who = () => auth(ME, ROLE_SETS.student);
    expect(await summaryStatus(student, 'draft mine none 0')).toBe(403);
    expect(await summaryStatus(student, 'published mine hidden 0')).toBe(403);
    expect(await summaryStatus(student, 'draft foreign none 0')).toBe(404);
  });

  it('after ChapterDeleted the admin keeps her own quiz of that chapter, now a draft without one', async () => {
    const who = await adminOnly();
    await seed();
    const doc = await quizzes().findOne({ name: 'published mine readable 0' });
    chapterNames.delete('ch-1');
    const session = app.get<MongoClient>(KIT_MONGO).startSession();
    try {
      await session.withTransaction(() =>
        app.get(ChapterDeletedConsumer).handle(
          {
            id: new ObjectId().toHexString(),
            type: 'ChapterDeleted',
            version: 1,
            aggregate: { type: 'chapter', id: 'ch-1' },
            data: { chapterId: 'ch-1', modelIds: [], version: 3 },
          } as never,
          session,
        ),
      );
    } finally {
      await session.endSession();
    }
    const summary = await get(`/api/quizzes/${doc!._id}/summary`, async () => who);
    expect(summary.body).toMatchObject({ state: 'draft', chapterId: null });
    expect(await listed(async () => who, 'state=draft')).toContain(doc!._id);
  });

  it('the port of assessment sees her own draft; starting an attempt on it stays refused', async () => {
    await seed();
    const me = { sub: ME, roles: new Set(ROLE_SETS['admin without teacher']) } as unknown as Principal;
    for (const name of ['draft mine none 0', 'published mine hidden 0']) {
      const { _id } = (await quizzes().findOne({ name }))!;
      const facts = (await app.get(QuizzesPublicApi).quizFacts(_id, me))!;
      expect(decide(matrix, matrix.operations.get('getQuizSummary')!, me, facts).ok).toBe(true);
      expect(decide(matrix, matrix.operations.get('startQuizAttempt')!, me, facts).ok).toBe(false);
    }
  });

  it('QZ-047: hasIssues=true stays decided by quiz.list-issues alone', async () => {
    await seed();
    const all = await quizzes()
      .find({ issueCount: { $gt: 0 } })
      .toArray();
    const sorted = (rows: QuizDocument[]) => rows.map((r) => r._id).sort();
    const list = (roles: string[]) => listed(() => auth(ME, roles), 'hasIssues=true');
    expect(await list(ROLE_SETS.student)).toEqual([]);
    expect(await list(ROLE_SETS.teacher)).toEqual(sorted(all.filter((q) => q.ownerId === ME)));
    expect(await list(ROLE_SETS['admin without teacher'])).toEqual(sorted(all));
    expect(await list(ROLE_SETS['admin and teacher'])).toEqual(sorted(all));
  });
});

describe('the pass limit of a quiz (#1021, ASM-075)', () => {
  const put = async (id: string, over: Record<string, unknown>) =>
    http()
      .put(`/api/quizzes/${id}`)
      .set(await alice())
      .send(input(over));

  it('is 60 for a new quiz without it, is kept by an update without it, and is 60 for a stored quiz without it', async () => {
    const created = await create();
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.passPercent).toBe(60);
    const set = await put(created.body.id, { passPercent: 80, version: 1 });
    expect(set.body.passPercent, JSON.stringify(set.body)).toBe(80);
    const kept = await put(created.body.id, { version: 2 });
    expect(kept.body.passPercent).toBe(80);
    await quizzes().updateOne({ _id: created.body.id }, { $unset: { passPercent: '' } });
    const read = await http()
      .get(`/api/quizzes/${created.body.id}/with-answers`)
      .set(await alice());
    expect(read.body.passPercent).toBe(60);
  });

  it('refuses anything but a whole number from 1 to 100, pointing at the field', async () => {
    for (const passPercent of [0, 101, 59.5]) {
      const res = await create({ passPercent });
      expect(res.status).toBe(422);
      expect(res.body.errors).toEqual([
        expect.objectContaining({ pointer: '/passPercent', code: 'QUIZ_PASS_PERCENT_INVALID' }),
      ]);
    }
  });
});

// ------------------------------------------------------------------------------------------------- unfinished drafts

describe('the date of a quiz (#1058, QZ-093)', () => {
  const put = async (id: string, over: Record<string, unknown>) =>
    http()
      .put(`/api/quizzes/${id}`)
      .set(await alice())
      .send(input(over));

  it('is kept as a UTC instant, kept by an update that does not say it, and taken away by null', async () => {
    const created = await create();
    expect(created.body).toMatchObject({ dueAt: null, closeAfterDue: false, pastDue: false });
    const id = created.body.id;
    const set = await put(id, { dueAt: '2099-01-15T23:59:00+01:00', closeAfterDue: true, version: 1 });
    expect(set.body, JSON.stringify(set.body)).toMatchObject({
      dueAt: '2099-01-15T22:59:00.000Z',
      closeAfterDue: true,
      pastDue: false,
    });
    const kept = await put(id, { version: 2 });
    expect(kept.body).toMatchObject({ dueAt: '2099-01-15T22:59:00.000Z', closeAfterDue: true });
    const past = await put(id, { dueAt: '2020-01-01T00:00:00.000Z', version: 3 });
    expect(past.body).toMatchObject({ dueAt: '2020-01-01T00:00:00.000Z', pastDue: true });
    const none = await put(id, { dueAt: null, version: 4 });
    expect(none.body).toMatchObject({ dueAt: null, closeAfterDue: false, pastDue: false });
  });

  it('refuses a date without its zone', async () => {
    expect((await create({ dueAt: '2099-01-15T23:59:00' })).status).toBe(400);
  });

  it.each(['9999-12-31T23:59:00-01:00', '3000-01-01T00:00:00Z', '1999-12-31T23:59:00Z'])(
    'refuses the date %s, out of the years 2000 to 2999',
    async (dueAt) => {
      const res = await http()
        .post('/api/quizzes')
        .set(await alice())
        .send(input({ dueAt }));
      expect(res.status).toBe(422);
    },
  );
});

describe('an unfinished draft (QZ-070, zlesak/mish#1059)', () => {
  const put = async (id: string, over: Record<string, unknown>) =>
    http()
      .put(`/api/quizzes/${id}`)
      .set(await alice())
      .send(input(over));
  const withAnswers = (id: string) => get(`/api/quizzes/${id}/with-answers`, alice);
  const unfinished = () => ({
    description: '',
    questions: [
      {
        ...single(),
        questionText: '',
        options: [item('a', ''), item('b', '')],
        key: { type: 'SINGLE_CHOICE', correctItemId: '' },
      },
      { ...multiple(), options: [], key: { type: 'MULTIPLE_CHOICE', correctItemIds: [] } },
      open([]),
      { ...texture(), modelId: '', textureId: '', key: { type: 'TEXTURE_CLICK', areaId: '' } },
      { ...texture('m-draft'), key: { type: 'TEXTURE_CLICK', areaId: '' } },
    ],
  });

  it('is stored, read back in the contract shapes, listed, and is nothing to repair', async () => {
    const res = await create(unfinished());
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.questions[0]).toMatchObject({ questionText: '', key: { correctItemId: '' } });
    expect(res.body.questions[3]).toMatchObject({ modelId: '', textureId: '' });
    expectShape(S('QuizWithAnswers'), res.body);
    const detail = await get(`/api/quizzes/${res.body.id}`, alice);
    expectShape(S('Quiz'), detail.body);
    // Only the chosen, unpublished model is a finding of the detail; what is not chosen yet is not.
    expect(detail.body.issues.map((i: { code: string }) => i.code)).toEqual(['MODEL_NOT_PUBLISHED']);
    const list = await get('/api/quizzes', alice);
    expect(list.body.elements).toMatchObject([{ questionCount: 5 }]);
    expect((await quizzes().findOne({ _id: res.body.id }))!.modelIds).toEqual(['m-draft']);
    expect((await put(res.body.id, { ...unfinished(), questions: [], version: 1 })).status).toBe(200);
  });

  it('is not published: 422 names every missing place, and it stays a draft no student sees', async () => {
    const q = await createQuiz(unfinished());
    const res = await publish(q.id, 1);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors.map((e: { pointer: string }) => e.pointer)).toEqual(
      expect.arrayContaining(['/description', '/questions/0/questionText', '/questions/3/modelId']),
    );
    expect((await quizzes().findOne({ _id: q.id }))!.state).toBe('draft');
    expect((await get(`/api/quizzes/${q.id}/summary`, bart)).status).toBe(404);
    expect((await get('/api/quizzes', bart)).body.total).toBe(0);
  });

  it('keeps the shape, the limits and the name', async () => {
    for (const over of [{ name: '' }, { questions: [{ ...single(), questionText: 'x'.repeat(2001) }] }])
      expect((await create({ ...unfinished(), ...over })).status).toBe(422);
    const { key: _key, ...noKey } = single();
    expect((await create({ questions: [noKey] })).status).toBe(400);
    expect(await quizzes().countDocuments()).toBe(0);
  });

  it('a published quiz is not saved into an unfinished state', async () => {
    const q = await createQuiz();
    expect((await publish(q.id, 1)).status).toBe(200);
    const res = await put(q.id, { questions: [{ ...single(), questionText: '' }], version: 2 });
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([
      { pointer: '/questions/0/questionText', code: 'QUESTION_TEXT_EMPTY', params: { question: 1 } },
    ]);
    expect((await quizzes().findOne({ _id: q.id }))!.version).toBe(2);
  });

  it('a publish decided on the finished version does not publish what a save has since made unfinished', async () => {
    const q = await createQuiz();
    const finished = (await quizzes().findOne({ _id: q.id }))!;
    expect((await put(q.id, { ...unfinished(), version: 1 })).status).toBe(200);
    const result = await app.get(QuizzesService).publish(finished, 1);
    expect(result).toMatchObject({ ok: false, error: { code: 'VERSION_CONFLICT' } });
    expect((await quizzes().findOne({ _id: q.id }))!.state).toBe('draft');
    expect((await withAnswers(q.id)).body.state).toBe('draft');
  });
});

describe('QZ-094: the subchapter that explains a question', () => {
  it('is stored with the question, said only with the key, and taken as it is now', async () => {
    const quiz = await createQuiz({
      chapterId: 'ch-1',
      questions: [{ ...single(), subchapterId: 'sub-1' }, open()],
    });
    expect(quiz.questions.map((q) => q['subchapterId'])).toEqual(['sub-1', undefined]);
    const plain = await get(`/api/quizzes/${quiz.id}`, alice);
    expect(plain.status).toBe(200);
    expect(JSON.stringify(plain.body)).not.toContain('sub-1');
    const api = app.get(QuizzesPublicApi);
    const first = quiz.questions[0]!.questionId;
    expect(await api.textPlaces(quiz.id)).toEqual({ chapterId: 'ch-1', subchapters: new Map([[first, 'sub-1']]) });
  });

  it('an id of a wrong shape is refused; without a chapter or a choice there is no place', async () => {
    const res = await create({ questions: [{ ...single(), subchapterId: 'not an id' }] });
    expect(res.status).toBe(400);
    const api = app.get(QuizzesPublicApi);
    const loose = await createQuiz({ questions: [{ ...single(), subchapterId: 'sub-1' }] });
    expect(await api.textPlaces(loose.id)).toBeNull();
    const without = await createQuiz({ chapterId: 'ch-1', questions: [single()] });
    expect(await api.textPlaces(without.id)).toBeNull();
    expect(await api.textPlaces('missing')).toBeNull();
  });
});
