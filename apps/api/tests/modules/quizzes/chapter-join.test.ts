import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { loadMatrix, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { ChaptersModule, ChaptersPublicApi, ChapterTextSearch } from '../../../src/modules/chapters';
import { FlagsModule } from '../../../src/modules/flags';
import { ModelsModule } from '../../../src/modules/models';
import { QuizzesModule } from '../../../src/modules/quizzes/index';
import { QUIZZES_COLLECTION } from '../../../src/modules/quizzes/quiz';

// QZ-091: a quiz is joined only to a chapter that is the caller's own, or whose owner gave them the right to edit or to
// share it (the admin joins any). The REAL chapters module decides; what is already joined stays.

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

const CHAPTERS_COLLECTION = 'chapters';
const OWN = 'a'.repeat(24);
const SHARED = 'b'.repeat(24);
const EDITED = 'c'.repeat(24);
const FOREIGN = 'd'.repeat(24);
const UNKNOWN = 'f'.repeat(24);

const chapters = () => t.db.collection<Record<string, unknown> & { _id: string }>(CHAPTERS_COLLECTION);
const chapter = (_id: string, ownerId: string, collaborators: { userId: string; right: string }[] = []) => ({
  _id,
  name: `Kapitola ${_id[0]}`,
  state: 'draft',
  ownerId,
  collaborators,
  accessGrants: [],
  version: 1,
});

beforeEach(async () => {
  for (const c of [CHAPTERS_COLLECTION, QUIZZES_COLLECTION, 'quizzes_chapters'])
    await t.db.collection(c).deleteMany({});
  await chapters().insertMany([
    chapter(OWN, 'alice'),
    chapter(SHARED, 'dana', [{ userId: 'alice', right: 'share' }]),
    chapter(EDITED, 'dana', [{ userId: 'alice', right: 'edit' }]),
    chapter(FOREIGN, 'dana'),
  ]);
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const alice = () => auth('alice', ['teacher']);
const carol = () => auth('carol', ['admin']);
const carolTeaching = () => auth('carol', ['admin', 'teacher']);
type Who = () => Promise<Record<string, string>>;

const QUESTION = {
  type: 'OPEN_TEXT',
  questionText: 'Jak?',
  points: 1,
  key: { type: 'OPEN_TEXT', acceptableAnswers: ['tak'], exactMatch: false },
};
const input = (chapterId: string | null, name = 'Kvíz') => ({
  name,
  description: 'Popis',
  chapterId,
  timeLimit: 0,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions: [],
});
const create = async (chapterId: string | null, who: Who = alice) =>
  http()
    .post('/api/quizzes')
    .set(await who())
    .send(input(chapterId));
const update = async (id: string, version: number, chapterId: string | null, who: Who = alice) =>
  http()
    .put(`/api/quizzes/${id}`)
    .set(await who())
    .send({ ...input(chapterId, `Kvíz ${version}`), version });
const stored = (id: string) =>
  t.db.collection<{ _id: string; chapterId: string | null }>(QUIZZES_COLLECTION).findOne({ _id: id });
const refusal = (code: string) => ({ code: 'VALIDATION_FAILED', errors: [{ pointer: '/chapterId', code }] });
const created = async (chapterId: string | null) => {
  const res = await create(chapterId);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
};

describe('joining a quiz to a chapter (QZ-091)', () => {
  it('own, shared and edited chapters are joined', async () => {
    for (const id of [OWN, SHARED, EDITED]) await created(id);
  });

  it("somebody else's chapter is refused on create and on update, and nothing is stored", async () => {
    const res = await create(FOREIGN);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject(refusal('CHAPTER_NOT_SHARED'));
    expect(JSON.stringify(res.body)).not.toContain('Kapitola d');
    expect(await t.db.collection(QUIZZES_COLLECTION).countDocuments()).toBe(0);

    const id = await created(OWN);
    const changed = await update(id, 1, FOREIGN);
    expect(changed.status).toBe(422);
    expect(changed.body).toMatchObject(refusal('CHAPTER_NOT_SHARED'));
    expect(await stored(id)).toMatchObject({ chapterId: OWN, name: 'Kvíz', version: 1 });
  });

  it('a chapter that does not exist, and one the caller cannot read, answer alike', async () => {
    const res = await create(UNKNOWN);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject(refusal('CHAPTER_NOT_FOUND'));
    const api = app.get(ChaptersPublicApi);
    const student = { sub: 'bart', roles: new Set(['student' as const]) };
    expect(await api.joinRight(student, FOREIGN)).toBe('not-found');
    expect(await api.joinRight(student, UNKNOWN)).toBe('not-found');
  });

  it('a join that is already there passes every save, also when the right ended; removing it is always possible', async () => {
    const id = await created(SHARED);
    await chapters().updateOne({ _id: SHARED }, { $set: { collaborators: [] } });
    expect((await update(id, 1, SHARED)).status).toBe(200);
    // A change needs the right again.
    const other = await update(id, 2, FOREIGN);
    expect(other.body).toMatchObject(refusal('CHAPTER_NOT_SHARED'));
    expect((await update(id, 2, null)).status).toBe(200);
    const back = await update(id, 3, SHARED);
    expect(back.body).toMatchObject(refusal('CHAPTER_NOT_SHARED'));
    expect(await stored(id)).toMatchObject({ chapterId: null });
  });

  it("the right of the one who saves counts: the admin joins any chapter, the owner keeps the admin's join", async () => {
    const id = await created(null);
    expect((await update(id, 1, FOREIGN)).status).toBe(422);
    const admin = await update(id, 1, FOREIGN, carol);
    expect(admin.status, JSON.stringify(admin.body)).toBe(200);
    expect((await update(id, 2, FOREIGN)).status).toBe(200);
    expect((await create(FOREIGN, carolTeaching)).status).toBe(201);
  });

  it('an administrator without the teacher role joins any chapter to a quiz they update', async () => {
    const id = await created(null);
    const res = await update(id, 1, FOREIGN, carol);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(await stored(id)).toMatchObject({ chapterId: FOREIGN });
  });

  it('publishing and unpublishing still work once the right to the joined chapter ended', async () => {
    const res = await http()
      .post('/api/quizzes')
      .set(await alice())
      .send({ ...input(SHARED), questions: [QUESTION] });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    await chapters().updateOne({ _id: SHARED }, { $set: { collaborators: [] } });
    const act = async (action: string, version: number) =>
      http()
        .post(`/api/quizzes/${res.body.id}/${action}`)
        .set(await alice())
        .send({ version });
    const published = await act('publish', 1);
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect((await act('unpublish', 2)).status).toBe(200);
    expect(await stored(res.body.id as string)).toMatchObject({ chapterId: SHARED });
  });
});
