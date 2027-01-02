import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import type { MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { KIT_MONGO, loadMatrix, ServiceKitModule, withTransaction, type Principal } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { ChaptersPublicApi, ChapterTextSearch } from '../../../src/modules/chapters';
import { FlagsModule } from '../../../src/modules/flags';
import { QuizzesModule, QuizzesPublicApi } from '../../../src/modules/quizzes/index';
import { GroupDeletedConsumer } from '../../../src/modules/quizzes/group-deleted.consumer';
import { QuizTargets } from '../../../src/modules/quizzes/ports';
import {
  allowanceFor,
  allowedMinutes,
  MAX_TIME_EXCEPTIONS,
  sameTarget,
  TIME_EXCEPTIONS_COLLECTION,
} from '../../../src/modules/quizzes/time-exceptions';
import { QUIZZES_COLLECTION } from '../../../src/modules/quizzes/quiz';

// QZ-095 (#1013): more time at one quiz. The routes and their matrix cells are also generated in quizzes.test.ts.

const chapters = {
  iterateChaptersForIndex: async function* () {},
  getChapterForIndex: async () => null,
  filterReadable: async (_p: Principal, ids: readonly string[]) => [...ids],
  readableQuickChapters: async () => [],
  getChapterNames: async () => new Map(),
  joinRight: async () => 'allowed',
} as unknown as ChaptersPublicApi;

/** alice owns g-1; bart and cyril are students, dana is not one; bart is in g-1 and g-2. */
const names = new Map([
  ['bart', 'Bart Novák'],
  ['cyril', 'Cyril Malý'],
  ['alice', 'Alice'],
]);
/** What happens between the check of a target and the transaction that writes it. */
let meanwhile: () => Promise<unknown> = async () => {};
const deletedGroups = new Set<string>();
const targets: QuizTargets = {
  grantableGroup: async (p, id) => {
    await meanwhile();
    return p.sub === 'alice' && id === 'g-1' ? { id } : null;
  },
  holdGroup: async (id) => !deletedGroups.has(id),
  grantedGroups: async (ids) => new Map(ids.map((id) => [id, { name: `Skupina ${id}`, ownerId: 'alice' }])),
  groupIdsOf: async (sub) => (sub === 'bart' ? ['g-1', 'g-2'] : []),
  isStudent: async (sub) => {
    await meanwhile();
    return sub === 'bart' || sub === 'cyril';
  },
  displayNames: async (ids) => new Map(ids.flatMap((id) => (names.has(id) ? [[id, names.get(id)!] as const] : []))),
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
        matrix: loadMatrix(),
        logger: log.logger,
        keys: issuer.keys,
      }),
      NoTextSearchModule,
      FlagsModule.forRoot(defaultFlagValues()),
      QuizzesModule,
    ],
  })
    .overrideProvider(ChaptersPublicApi)
    .useValue(chapters)
    .overrideProvider(QuizTargets)
    .useValue(targets)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  meanwhile = async () => {};
  deletedGroups.clear();
  for (const c of [QUIZZES_COLLECTION, TIME_EXCEPTIONS_COLLECTION]) await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const alice = () => auth('alice', ['teacher']);

const input = (over: Record<string, unknown> = {}) => ({
  name: 'Kvíz',
  description: 'Popis',
  chapterId: null,
  timeLimit: 10,
  maxAttempts: null,
  showCorrectAnswers: false,
  questions: [
    {
      type: 'SINGLE_CHOICE',
      questionText: 'Která?',
      points: 1,
      options: [
        { itemId: 'a', text: 'A' },
        { itemId: 'b', text: 'B' },
      ],
      key: { type: 'SINGLE_CHOICE', correctItemId: 'b' },
    },
  ],
  ...over,
});

async function createQuiz(over: Record<string, unknown> = {}) {
  const res = await http()
    .post('/api/quizzes')
    .set(await alice())
    .send(input(over));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body as { id: string; version: number };
}
const url = (id: string) => `/api/quizzes/${id}/time-exceptions`;
const user = (userId: string) => ({ type: 'user', userId });
const group = (groupId: string) => ({ type: 'group', groupId });
const put = async (id: string, target: object, allowance: string) =>
  http()
    .put(url(id))
    .set(await alice())
    .send({ target, allowance });
const list = async (id: string) =>
  (
    await http()
      .get(url(id))
      .set(await alice())
  ).body.elements as { id: string }[];
const api = () => app.get(QuizzesPublicApi);
const principal = (sub: string): Principal => ({ sub, roles: new Set(['student']) }) as unknown as Principal;
const audits = () => log.lines().filter((l) => String(l['event.action']).startsWith('time-exception'));

describe('the rules of the limit', () => {
  const entry = (target: ReturnType<typeof user> | ReturnType<typeof group>, allowance: string) =>
    ({ id: 'x', target, allowance }) as never;

  it('the most generous of the entries for the person or her groups wins', () => {
    const entries = [entry(user('bart'), 'x1.25'), entry(group('g-2'), 'x2'), entry(group('g-9'), 'unlimited')];
    expect(allowanceFor(entries, 'bart', ['g-2'])).toBe('x2');
    expect(allowanceFor([...entries, entry(group('g-2'), 'unlimited')], 'bart', ['g-2'])).toBe('unlimited');
    expect(allowanceFor(entries, 'cyril', [])).toBeNull();
    // An id of a user is not an id of a group.
    expect(allowanceFor([entry(group('bart'), 'x2')], 'bart', [])).toBeNull();
  });

  it('a student and a group with the same id are two targets', () => {
    expect(sameTarget(user('bart') as never, group('bart') as never)).toBe(false);
    expect(sameTarget(user('bart') as never, user('bart') as never)).toBe(true);
  });

  it('a started minute counts; no limit stays no limit', () => {
    expect(allowedMinutes(10, 'x1.25')).toBe(13);
    // 6.25: up, not to the nearest.
    expect(allowedMinutes(5, 'x1.25')).toBe(7);
    expect(allowedMinutes(10, 'x1.5')).toBe(15);
    expect(allowedMinutes(10, 'x2')).toBe(20);
    expect(allowedMinutes(10, 'unlimited')).toBe(0);
    expect(allowedMinutes(10, null)).toBe(10);
    expect(allowedMinutes(0, 'x2')).toBe(0);
  });
});

describe('time exceptions (QZ-095)', () => {
  it('one entry per target, named for the editor; the quiz keeps its version and carries none of it', async () => {
    const quiz = await createQuiz();
    expect((await put(quiz.id, user('bart'), 'x1.25')).status).toBe(200);
    expect((await put(quiz.id, user('bart'), 'x2')).status).toBe(200);
    const res = await put(quiz.id, group('g-1'), 'unlimited');
    expect(res.body.elements).toMatchObject([
      { target: user('bart'), allowance: 'x2', userName: 'Bart Novák' },
      { target: group('g-1'), allowance: 'unlimited', groupName: 'Skupina g-1' },
    ]);
    for (const view of ['', '/summary', '/with-answers']) {
      const read = await http()
        .get(`/api/quizzes/${quiz.id}${view}`)
        .set(await alice());
      expect(read.body.version).toBe(quiz.version);
      expect(JSON.stringify(read.body)).not.toContain('allowance');
      expect(JSON.stringify(read.body)).not.toContain('bart');
    }
  });

  it('a save of the questions keeps them', async () => {
    const quiz = await createQuiz();
    await put(quiz.id, user('bart'), 'x2');
    const saved = await http()
      .put(`/api/quizzes/${quiz.id}`)
      .set(await alice())
      .send({ ...input({ name: 'Jiný' }), version: quiz.version });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(await list(quiz.id)).toHaveLength(1);
  });

  it('only a student the search offers and a group the caller may grant; nothing for a quiz without a limit', async () => {
    const quiz = await createQuiz();
    const codes = async (res: Awaited<ReturnType<typeof put>>) => [res.status, res.body.errors?.[0]?.code];
    expect(await codes(await put(quiz.id, user('dana'), 'x2'))).toEqual([422, 'STUDENT_NOT_FOUND']);
    expect(await codes(await put(quiz.id, group('g-2'), 'x2'))).toEqual([422, 'GROUP_NOT_FOUND']);
    const open = await createQuiz({ timeLimit: 0 });
    expect(await codes(await put(open.id, user('bart'), 'x2'))).toEqual([422, 'QUIZ_WITHOUT_TIME_LIMIT']);
    expect((await put(quiz.id, user('bart'), 'x3')).status).toBe(400);
    expect(await list(quiz.id)).toEqual([]);
  });

  it('audits a change with ids only, a repeat not at all; a removal once, then 404', async () => {
    const quiz = await createQuiz();
    const before = audits().length;
    await put(quiz.id, user('bart'), 'x2');
    await put(quiz.id, user('bart'), 'x2');
    const [entry] = await list(quiz.id);
    const remove = async () =>
      http()
        .delete(`${url(quiz.id)}/${entry!.id}`)
        .set(await alice());
    expect((await remove()).status).toBe(204);
    expect((await remove()).status).toBe(404);
    const records = audits()
      .slice(before)
      .filter((l) => l['event.outcome'] === 'success');
    expect(records.map((l) => l['event.action'])).toEqual(['time-exception-set', 'time-exception-removed']);
    for (const record of records) {
      expect(record).toMatchObject({ 'mish.entity.id': quiz.id, 'mish.target.type': 'user', 'mish.target.id': 'bart' });
      expect(record['mish.entity.name']).toBeUndefined();
      expect(JSON.stringify(record)).not.toContain('Novák');
    }
  });

  it('own limit: only the caller, only where it differs', async () => {
    const quiz = await createQuiz();
    await put(quiz.id, group('g-1'), 'x1.5');
    // A draft is not hers to see: nothing of its exceptions either.
    expect(await api().ownTimeLimit(quiz.id, principal('bart'))).toBeNull();
    await http()
      .post(`/api/quizzes/${quiz.id}/publish`)
      .set(await alice())
      .send({ version: quiz.version });
    expect(await api().timeLimitFor(quiz.id, 'bart', 10)).toBe(15);
    expect(await api().ownTimeLimit(quiz.id, principal('bart'))).toBe(15);
    expect(await api().timeLimitFor(quiz.id, 'cyril', 10)).toBe(10);
    expect(await api().ownTimeLimit(quiz.id, principal('cyril'))).toBeNull();
  });

  const listed = async (sub: string, roles: string[]) => {
    const res = await http()
      .get('/api/quizzes')
      .set(await auth(sub, roles));
    expect(res.status).toBe(200);
    return res.body.elements as { ownTimeLimit?: number }[];
  };

  it('the list says the own limit of the caller and nothing of anybody else', async () => {
    const quiz = await createQuiz();
    await put(quiz.id, user('bart'), 'unlimited');
    await http()
      .post(`/api/quizzes/${quiz.id}/publish`)
      .set(await alice())
      .send({ version: quiz.version });
    expect(await listed('bart', ['student'])).toMatchObject([{ timeLimit: 10, ownTimeLimit: 0 }]);
    const [other] = await listed('cyril', ['student']);
    expect(other).not.toHaveProperty('ownTimeLimit');
    expect((await listed('alice', ['teacher']))[0]).not.toHaveProperty('ownTimeLimit');
  });

  it('an entry is removed only through its own quiz', async () => {
    const mine = await createQuiz();
    const other = await createQuiz({ name: 'Druhý' });
    await put(other.id, user('bart'), 'x2');
    const [entry] = await list(other.id);
    const res = await http()
      .delete(`${url(mine.id)}/${entry!.id}`)
      .set(await alice());
    expect(res.status).toBe(404);
    expect(await list(other.id)).toHaveLength(1);
  });

  it(`at most ${MAX_TIME_EXCEPTIONS} entries; one that is there still changes`, async () => {
    const quiz = await createQuiz();
    const entries = Array.from({ length: MAX_TIME_EXCEPTIONS }, (_, i) => ({
      id: String(i).padStart(24, '0'),
      target: user(i === 0 ? 'cyril' : `student-${i}`),
      allowance: 'x2',
    }));
    await t.db.collection(TIME_EXCEPTIONS_COLLECTION).insertOne({ _id: quiz.id as never, entries });
    const res = await put(quiz.id, user('bart'), 'x2');
    expect([res.status, res.body.errors?.[0]?.code]).toEqual([422, 'TIME_EXCEPTION_LIMIT']);
    expect((await put(quiz.id, user('cyril'), 'x1.5')).status).toBe(200);
  });

  it('a quiz or a group deleted while an entry is set leaves nothing behind', async () => {
    const stored = () => t.db.collection(TIME_EXCEPTIONS_COLLECTION).countDocuments();
    const grouped = await createQuiz();
    deletedGroups.add('g-1');
    const refused = await put(grouped.id, group('g-1'), 'x2');
    expect([refused.status, refused.body.errors?.[0]?.code]).toEqual([422, 'GROUP_NOT_FOUND']);
    expect(await stored()).toBe(0);

    const quiz = await createQuiz();
    meanwhile = async () =>
      http()
        .delete(`/api/quizzes/${quiz.id}?version=${quiz.version}`)
        .set(await alice());
    expect((await put(quiz.id, user('bart'), 'x2')).status).toBe(404);
    expect(await stored()).toBe(0);
  });

  it('nothing is left of a deleted group, an erased person or a deleted quiz', async () => {
    const quiz = await createQuiz();
    await put(quiz.id, user('bart'), 'x2');
    await put(quiz.id, user('cyril'), 'x2');
    await put(quiz.id, group('g-1'), 'x2');
    await api().erase('bart');
    await withTransaction(app.get<MongoClient>(KIT_MONGO), (session) =>
      app.get(GroupDeletedConsumer).handle(
        {
          eventId: 'e-1',
          type: 'GroupDeleted',
          version: 1,
          occurredAt: new Date().toISOString(),
          aggregate: { type: 'group', id: 'g-1' },
          data: { groupId: 'g-1', version: 2 },
        } as never,
        session,
      ),
    );
    expect(await list(quiz.id)).toMatchObject([{ target: user('cyril') }]);
    const gone = await http()
      .delete(`/api/quizzes/${quiz.id}?version=${quiz.version}`)
      .set(await alice());
    expect(gone.status).toBe(204);
    expect(await t.db.collection(TIME_EXCEPTIONS_COLLECTION).countDocuments()).toBe(0);
  });
});
