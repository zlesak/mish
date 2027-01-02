import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import { loadMatrix, ServiceKitModule, type LearningStatement } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { FEATURE_FLAGS, FlagsModule } from '../../../src/modules/flags';
import type { ServerFlags } from '@mish/flags/server';
import { objectors } from '../../../src/modules/analytics/exclusions';
import { reachMatch } from '../../../src/modules/analytics/reach';
import { PREFERENCES_COLLECTION, STATEMENTS_COLLECTION } from '../../../src/modules/analytics/statements';
import { AnalyticsTeacherController } from '../../../src/modules/analytics/teacher.controller';
import { TEACHER_ANALYTICS_PROVIDERS } from '../../../src/modules/analytics/teacher.providers';
import { TeacherAnalyticsSources, type TextureQuestionRef } from '../../../src/modules/analytics/teacher-sources';

// AN-5 (ADR 0008 R75, R77): the three aggregates a teacher sees of their own content, from seeded `analytics_statements`
// (the T1/T2 producers are other items): chapter reach, problem areas of a model, study and result of a quiz. Real guard,
// real matrix, real Mongo with the real migrations; the other modules' answers (owners, outline, quizzes) are a fake of
// the one port analytics owns. Rules AN-026 … AN-029, S2 (foreign content), S3 (k >= 5), AN-052 (objection).

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();

const CHAPTER = 'ch-alice';
const SUBS = [
  { id: 's1', title: 'Úvod' },
  { id: 's2', title: 'Kostra' },
  { id: 's3', title: 'Svaly' },
  { id: 's4', title: 'Nervy' },
  { id: 's5', title: 'Cévy' },
];

class FakeSources extends TeacherAnalyticsSources {
  chapters = new Map<string, { ownerId: string | null; subchapters: { id: string; title: string }[] }>();
  models = new Map<string, string | null>();
  quizzes = new Map<string, { ownerId: string | null; chapterId: string | null }>();
  textureQuestions: (TextureQuestionRef & { ownerId: string; modelId: string })[] = [];
  names = new Map<string, Map<string, string>>();
  async chapter(id: string) {
    return this.chapters.get(id) ?? null;
  }
  async modelOwner(id: string) {
    return this.models.has(id) ? { ownerId: this.models.get(id)! } : null;
  }
  async quizOwnership(id: string) {
    const q = this.quizzes.get(id);
    return q === undefined ? null : { ownerId: q.ownerId };
  }
  async quizChapterId(id: string) {
    return this.quizzes.get(id)?.chapterId ?? null;
  }
  async ownedTextureQuestions(modelId: string, ownerId: string) {
    return this.textureQuestions.filter((q) => q.modelId === modelId && q.ownerId === ownerId);
  }
  async areaNames(modelId: string, textureId: string) {
    return this.names.get(`${modelId}/${textureId}`) ?? null;
  }
  /**
   * A trap, not part of the port (PV-5, R87 amendment): study impact has no group / course filter. Should code ever ask
   * for a filter's students again, it gets the groups that differ by one student: (all 12 / all but key(1)) and the regression test below
   * sees the counts differ.
   */
  async studentKeys(filter: { groupId?: string; courseId?: string }) {
    const all = [1, 2, 3, 4, 5, 6, 21, 22, 23, 24, 25, 26].map(key);
    if (filter.groupId === undefined && filter.courseId === undefined) return undefined;
    return filter.groupId === 'G-without-x' ? all.filter((k) => k !== key(1)) : all;
  }
}

let t: TestDatabase;
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createTestIssuer>>;
const sources = new FakeSources();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        keys: issuer.keys,
        logger: captureLogger().logger,
      }),
      FlagsModule.forRoot(defaultFlagValues()),
    ],
    controllers: [AnalyticsTeacherController],
    providers: [...TEACHER_ANALYTICS_PROVIDERS, { provide: TeacherAnalyticsSources, useValue: sources }],
  }).compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await t?.close();
});

beforeEach(async () => {
  await t.db.collection(STATEMENTS_COLLECTION).deleteMany({});
  await t.db.collection(PREFERENCES_COLLECTION).deleteMany({});
  sources.chapters = new Map([[CHAPTER, { ownerId: 'alice', subchapters: SUBS }]]);
  sources.models = new Map([['m1', 'alice']]);
  sources.quizzes = new Map([['qz1', { ownerId: 'alice', chapterId: CHAPTER }]]);
  sources.textureQuestions = [];
  sources.names = new Map();
});

const http = () => request(app.getHttpServer());
const as = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await issuer.token({ sub, roles })}` });
const alice = () => as('alice', ['student', 'teacher']);
const dana = () => as('dana', ['student', 'teacher']);
const admin = () => as('carol', ['student', 'admin']);
const bart = () => as('bart', ['student']);

// -------------------------------------------------------------------------------------------------- seeding
// Pseudonyms of the seeded learners; the response must never contain one.
const key = (n: number) => `learner-${String(n).padStart(2, '0')}-aaaaaaaa`.slice(0, 22).padEnd(22, 'x');
const NOW = Date.now() + 60_000; // at or after the real time: the TTL monitor never removes what a test counts
const at = (offsetMs: number) => new Date(NOW + offsetMs);
let seq = 0;
async function seed(docs: Omit<LearningStatement, '_id' | 'stored'>[]): Promise<void> {
  if (docs.length === 0) return;
  await t.db.collection<LearningStatement>(STATEMENTS_COLLECTION).insertMany(
    docs.map((d) => ({ ...d, _id: `st-${++seq}`, stored: new Date() })),
    { ordered: false },
  );
}
const ctx = (extra: Record<string, unknown> = {}) => ({ src: 'server' as const, rel: 'test', ...extra });
const opened = (k: string, chapterId = CHAPTER, ts = at(0)) => ({
  k,
  v: 'experienced' as const,
  o: { t: 'chapter' as const, id: chapterId },
  c: ctx({ chapterId }),
  ts,
});
const completedSub = (k: string, sub: string, ts = at(1000), chapterId = CHAPTER) => ({
  k,
  v: 'completed' as const,
  o: { t: 'subchapter' as const, id: sub, p: chapterId },
  c: ctx({ chapterId }),
  ts,
});
const dwell = (k: string, sub: string, durationMs: number, chapterId = CHAPTER) => ({
  k,
  v: 'experienced' as const,
  o: { t: 'subchapter' as const, id: sub, p: chapterId },
  r: { durationMs },
  c: { src: 'client' as const, rel: 'test' },
  ts: at(500),
});
/** `n` learners from `from`, each having opened the chapter. */
const learners = (n: number, from = 1) => Array.from({ length: n }, (_, i) => key(from + i));
const objection = (k: string) =>
  t.db.collection(PREFERENCES_COLLECTION).insertOne({ _id: k as never, objection: true, updated: new Date() });

// ------------------------------------------------------------------------------------------------ contract
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'analytics.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}
function expectShape(name: string, body: unknown): void {
  const validate = ajv.getSchema(`https://mish.test/api/analytics.yaml#/components/schemas/${name}`);
  if (validate === undefined) throw new Error(`no schema ${name}`);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
}

// ---------------------------------------------------------------------------------------------- chapter reach
describe('getChapterReach (AN-026, AN-027)', () => {
  const reach = async (who = alice(), id = CHAPTER) =>
    http()
      .get(`/api/analytics/chapters/${id}/reach`)
      .set(await who);

  it('AN-026/R91: 0 and 4 readers are both `learnerCount: null` ("Zatím málo dat"), 5 readers are 5; the threshold is the server\'s', async () => {
    const insufficient = {
      chapterId: CHAPTER,
      learnerCount: null,
      sufficient: false,
      subchapters: [],
      readingTimeMeasured: true,
    };
    // 0 readers: null like 1-4, so that "nobody yet" cannot be told from "somebody" in a small chapter (R91)
    let res = await reach();
    expect(res.status).toBe(200);
    expect(res.body).toEqual(insufficient);
    expectShape('ChapterReach', res.body);
    const ks = learners(5);
    await seed(ks.slice(0, 4).flatMap((k) => [opened(k), completedSub(k, 's1')]));
    res = await reach();
    expect(res.body).toEqual(insufficient);
    expectShape('ChapterReach', res.body);
    await seed([opened(ks[4]!), completedSub(ks[4]!, 's1')]);
    res = await reach();
    expect(res.body).toMatchObject({ chapterId: CHAPTER, learnerCount: 5, sufficient: true });
    expectShape('ChapterReach', res.body);
  });

  it('AN-026: 5 students are enough; a subchapter count is shown only when both sides have at least 5', async () => {
    const ks = learners(5);
    await seed(ks.flatMap((k) => [opened(k), completedSub(k, 's1')]));
    const res = await reach();
    expect(res.body.learnerCount).toBe(5);
    expect(res.body.sufficient).toBe(true);
    // s1: all 5 completed -> "all" would say of each of the 5 that they did (homogeneity), so null; s2 nobody -> null
    expect(res.body.subchapters.map((s: { subchapterId: string }) => s.subchapterId)).toEqual(SUBS.map((s) => s.id));
    for (const s of res.body.subchapters) expect([s.opened, s.completed, s.medianDwellMs]).toEqual([null, null, null]);
  });

  it('AN-047: with reading time off neither a median nor "opened" is claimed, older records included, and it says so', async () => {
    const ks = learners(12);
    await seed(ks.map((k) => opened(k)));
    await seed(ks.slice(0, 7).map((k, i) => dwell(k, 's2', 10_000 + i * 1000)));
    expect((await reach()).body.readingTimeMeasured).toBe(true);
    vi.spyOn(app.get<ServerFlags>(FEATURE_FLAGS), 'isEnabled').mockImplementation(
      async (n) => n !== 'analytics.reading-time',
    );
    const res = await reach();
    expectShape('ChapterReach', res.body);
    expect(res.body.readingTimeMeasured).toBe(false);
    expect(res.body.subchapters.map((s: { medianDwellMs: unknown }) => s.medianDwellMs)).toEqual(SUBS.map(() => null));
    // Without the time only a completion would tell of an opening: 12 who opened and 6 who finished must not read 6.
    expect(res.body.subchapters.map((s: { opened: unknown }) => s.opened)).toEqual(SUBS.map(() => null));
    vi.restoreAllMocks();
  });

  it('AN-026: 12 students, h2 read by 9 -> completed null (3 did not); read by 6 -> 6; opened and the median follow the same rule', async () => {
    const ks = learners(12);
    await seed(ks.map((k) => opened(k)));
    // s2: 6 completed, 7 have a reading time (opened = 7: 12 - 7 = 5 did not)
    await seed(ks.slice(0, 6).map((k) => completedSub(k, 's2')));
    await seed(ks.slice(0, 7).map((k, i) => dwell(k, 's2', 10_000 + i * 1000)));
    // s3: 9 completed (3 did not) -> null; reading time of only 4 -> no median
    await seed(ks.slice(0, 9).map((k) => completedSub(k, 's3')));
    await seed(ks.slice(0, 4).map((k) => dwell(k, 's3', 5000)));
    const res = await reach();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expectShape('ChapterReach', res.body);
    const by = Object.fromEntries(res.body.subchapters.map((s: { subchapterId: string }) => [s.subchapterId, s]));
    // dwell of s2: 10, 11, ..., 16 s -> the median of 7 is 13 s; the title is the outline's
    expect(by.s2).toEqual({ subchapterId: 's2', title: 'Kostra', opened: 7, completed: 6, medianDwellMs: 13_000 });
    expect(by.s3.completed).toBeNull();
    expect(by.s3.opened).toBeNull();
    expect(by.s3.medianDwellMs).toBeNull();
    expect(by.s4).toEqual({ subchapterId: 's4', title: 'Nervy', opened: null, completed: null, medianDwellMs: null });
  });

  it('the median of a learner who came back sums their visits; an even count averages the middle two', async () => {
    const ks = learners(6);
    await seed(ks.map((k) => opened(k)));
    // 6 learners with reading time on s1: 2+2 (two visits) = 4 s, 6, 8, 10, 12, 14 -> median (8 + 10) / 2 = 9 s
    await seed([dwell(ks[0]!, 's1', 2000), dwell(ks[0]!, 's1', 2000)]);
    await seed(ks.slice(1).map((k, i) => dwell(k, 's1', 6000 + i * 2000)));
    await seed(ks.slice(0, 5).map((k) => completedSub(k, 's1')));
    const s1 = (await reach()).body.subchapters[0];
    expect(s1.medianDwellMs).toBe(9000);
  });

  it("statements of another chapter, of the chapter's quiz and of a model do not count", async () => {
    const ks = learners(5);
    await seed(ks.map((k) => opened(k, 'ch-other')));
    await seed(ks.map((k) => completedSub(k, 's1', at(1000), 'ch-other')));
    const res = await reach();
    expect(res.body).toEqual({
      chapterId: CHAPTER,
      learnerCount: null,
      sufficient: false,
      subchapters: [],
      readingTimeMeasured: true,
    });
  });

  it('AN-052: a student with an objection is left out entirely (5 students, 1 objects -> not enough)', async () => {
    const ks = learners(5);
    await seed(ks.flatMap((k) => [opened(k), completedSub(k, 's1')]));
    await objection(ks[2]!);
    const res = await reach();
    expect(res.body).toEqual({
      chapterId: CHAPTER,
      learnerCount: null,
      sufficient: false,
      subchapters: [],
      readingTimeMeasured: true,
    });
    await t.db.collection(PREFERENCES_COLLECTION).updateOne({ _id: ks[2] as never }, { $set: { objection: false } });
    expect((await reach()).body.learnerCount).toBe(5);
  });

  it('AN-052: more objectors than the cap are refused (fail closed), never cut off and counted back in', async () => {
    for (const n of [1, 2, 3]) await objection(key(n));
    expect(await objectors(t.db, 3)).toHaveLength(3);
    await expect(objectors(t.db, 2)).rejects.toThrow(/objectors/);
  });

  it('R77/S7: nothing of an individual comes out (no pseudonym, no timestamp, no statement id)', async () => {
    const ks = learners(8);
    await seed(ks.flatMap((k) => [opened(k), completedSub(k, 's1'), dwell(k, 's1', 4000)]));
    await seed(ks.slice(0, 5).flatMap((k) => [completedSub(k, 's2')]));
    const text = JSON.stringify((await reach()).body);
    for (const k of ks) expect(text).not.toContain(k);
    expect(text).not.toMatch(/st-\d+/);
    expect(text).not.toMatch(/20\d\d-\d\d-\d\dT/);
  });

  it('AN-027: the owner and an admin may; another teacher 403, a student 403 ROLE_REQUIRED, unknown 404, anonymous 401', async () => {
    await seed(learners(5).map((k) => opened(k)));
    expect((await reach(alice())).status).toBe(200);
    expect((await reach(admin())).status).toBe(200);
    const foreign = await reach(dana());
    expect(foreign.status).toBe(403);
    expect(JSON.stringify(foreign.body)).not.toContain('learnerCount');
    const student = await reach(bart());
    expect(student.status).toBe(403);
    expect(student.body.code).toBe('ROLE_REQUIRED');
    expect((await reach(alice(), 'ch-unknown')).status).toBe(404);
    expect((await http().get(`/api/analytics/chapters/${CHAPTER}/reach`)).status).toBe(401);
    expect((await reach(alice(), 'bad id!')).status).toBe(400);
  });

  it("a chapter without an owner is nobody's: a teacher gets 403, an admin 200", async () => {
    sources.chapters.set('ch-orphan', { ownerId: null, subchapters: SUBS });
    expect((await reach(alice(), 'ch-orphan')).status).toBe(403);
    expect((await reach(admin(), 'ch-orphan')).status).toBe(200);
  });

  it('the query uses an index (no collection scan): the reach of one chapter does not read the others', async () => {
    const plan = async (filter: object) => {
      const explained = (await t.db.collection(STATEMENTS_COLLECTION).find(filter).explain('queryPlanner')) as {
        queryPlanner: { winningPlan: unknown };
      };
      return JSON.stringify(explained.queryPlanner.winningPlan);
    };
    for (const filter of reachMatch(CHAPTER, [])) {
      const winning = await plan(filter);
      expect(winning).toContain('IXSCAN');
      expect(winning).not.toContain('COLLSCAN');
    }
  });
});

// -------------------------------------------------------------------------------------------- problem areas
describe('getModelProblemAreas (AN-028)', () => {
  const areas = async (who = alice(), id = 'm1') =>
    http()
      .get(`/api/analytics/models/${id}/problem-areas`)
      .set(await who);
  // The key token is the area's stable id (ADR 0009 R88, AN-065).
  const RED = 'area-red';
  const GREEN = 'area-green';
  const BLUE = 'area-blue';
  /** One `completed` record of a quiz with texture answers: [questionId, key area id, outcome]. */
  const completed = (
    k: string,
    quizId: string,
    answers: [string, string, 'correct' | 'incorrect' | 'unanswered'][],
  ) => ({
    k,
    v: 'completed' as const,
    o: { t: 'quiz' as const, id: quizId },
    r: {
      completion: 'submitted' as const,
      score: 0.5,
      q: answers.map(([id, areaId, o]) => ({
        id,
        o,
        key: [areaId],
        ...(o === 'unanswered' ? {} : { resp: [o === 'correct' ? areaId : BLUE] }),
      })),
    },
    c: ctx({ quizId, attempt: 1 }),
    ts: at(2000),
  });

  beforeEach(() => {
    sources.textureQuestions = [
      { modelId: 'm1', ownerId: 'alice', quizId: 'qa', questionId: 'a-red', textureId: 't1' },
      { modelId: 'm1', ownerId: 'alice', quizId: 'qa', questionId: 'a-green', textureId: 't1' },
      { modelId: 'm1', ownerId: 'alice', quizId: 'qa', questionId: 'a-old', textureId: 't1' },
      { modelId: 'm1', ownerId: 'alice', quizId: 'qb', questionId: 'b-only', textureId: 't1' },
      { modelId: 'm1', ownerId: 'dana', quizId: 'qd', questionId: 'd-red', textureId: 't1' },
    ];
    sources.names.set(
      'm1/t1',
      new Map([
        [RED, 'Lalok'],
        [GREEN, 'Krk'],
      ]),
    );
  });

  it("counts the answers per key area from the owner's quizzes, errors first; no k >= 5 here (the owner sees each result anyway)", async () => {
    await seed([
      // red: 4 answers, 3 wrong or unanswered (0.75); green: 2 answers, 1 wrong (0.5)
      completed(key(1), 'qa', [
        ['a-red', RED, 'correct'],
        ['a-green', GREEN, 'incorrect'],
      ]),
      completed(key(2), 'qa', [
        ['a-red', RED, 'incorrect'],
        ['a-green', GREEN, 'correct'],
      ]),
      completed(key(3), 'qa', [['a-red', RED, 'unanswered']]),
      completed(key(4), 'qa', [['a-red', RED, 'incorrect']]),
    ]);
    const res = await areas();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expectShape('ModelProblemAreas', res.body);
    expect(res.body).toEqual({
      modelId: 'm1',
      quizCount: 1,
      areas: [
        { areaId: RED, areaName: 'Lalok', answerCount: 4, errorShare: 0.75 },
        { areaId: GREEN, areaName: 'Krk', answerCount: 2, errorShare: 0.5 },
      ],
    });
  });

  it('AN-028: a quiz of another teacher over the same model does not count', async () => {
    await seed([
      completed(key(1), 'qa', [['a-red', RED, 'correct']]),
      completed(key(2), 'qd', [['d-red', RED, 'incorrect']]),
      completed(key(3), 'qd', [['d-red', RED, 'incorrect']]),
    ]);
    const res = await areas();
    expect(res.body.areas).toEqual([{ areaId: RED, areaName: 'Lalok', answerCount: 1, errorShare: 0 }]);
    expect(res.body.quizCount).toBe(1);
    sources.models.set('m1', 'dana');
    const danas = await areas(dana());
    expect(danas.body.areas).toEqual([{ areaId: RED, areaName: 'Lalok', answerCount: 2, errorShare: 1 }]);
  });

  it('only questions the quiz has over this model count; an area the model no longer has is named null', async () => {
    await seed([
      completed(key(1), 'qa', [
        ['a-red', RED, 'incorrect'],
        ['not-this-model', GREEN, 'incorrect'],
      ]),
      completed(key(2), 'qa', [['a-old', 'area-gone', 'incorrect']]),
      // a question of the owner's OTHER quiz inside this quiz's statement: the pair (quiz, question) is not a texture question
      completed(key(3), 'qa', [['b-only', RED, 'incorrect']]),
    ]);
    const res = await areas();
    expect(res.body.areas).toEqual([
      { areaId: 'area-gone', areaName: null, answerCount: 1, errorShare: 1 },
      { areaId: RED, areaName: 'Lalok', answerCount: 1, errorShare: 1 },
    ]);
  });

  it('AN-065: a key token that is no area id (a colour) does not count', async () => {
    await seed([completed(key(1), 'qa', [['a-red', '#ca1a1a', 'incorrect']])]);
    expect((await areas()).body.areas).toEqual([]);
  });

  it('a model nobody was asked about has no areas and no quizzes', async () => {
    expect((await areas()).body).toEqual({ modelId: 'm1', quizCount: 0, areas: [] });
  });

  it('AN-052: answers of a student with an objection are left out', async () => {
    await seed([
      completed(key(1), 'qa', [['a-red', RED, 'incorrect']]),
      completed(key(2), 'qa', [['a-red', RED, 'correct']]),
    ]);
    await objection(key(1));
    expect((await areas()).body.areas).toEqual([{ areaId: RED, areaName: 'Lalok', answerCount: 1, errorShare: 0 }]);
  });

  it('R77/S7: no pseudonym in the response', async () => {
    await seed([completed(key(1), 'qa', [['a-red', RED, 'incorrect']])]);
    expect(JSON.stringify((await areas()).body)).not.toContain(key(1));
  });

  it("AN-028: the model's owner and an admin may; another teacher 403; a student 403 ROLE_REQUIRED; unknown 404", async () => {
    expect((await areas(alice())).status).toBe(200);
    expect((await areas(admin())).status).toBe(200);
    expect((await areas(dana())).status).toBe(403);
    const student = await areas(bart());
    expect([student.status, student.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    expect((await areas(alice(), 'm-unknown')).status).toBe(404);
    expect((await http().get('/api/analytics/models/m1/problem-areas')).status).toBe(401);
  });
});

// --------------------------------------------------------------------------------------------- study impact
describe('getQuizStudyImpact (AN-029)', () => {
  const impact = async (who = alice(), id = 'qz1') =>
    http()
      .get(`/api/analytics/quizzes/${id}/study-impact`)
      .set(await who);
  const attempted = (k: string, attempt: number, ts: Date) => ({
    k,
    v: 'attempted' as const,
    o: { t: 'quiz' as const, id: 'qz1' },
    c: ctx({ quizId: 'qz1', chapterId: CHAPTER, attempt }),
    ts,
  });
  const finished = (k: string, attempt: number, score: number, ts: Date) => ({
    k,
    v: 'completed' as const,
    o: { t: 'quiz' as const, id: 'qz1' },
    r: { completion: 'submitted' as const, score, q: [] },
    c: ctx({ quizId: 'qz1', chapterId: CHAPTER, attempt }),
    ts,
  });
  /** A learner's first attempt (start at T = at(10_000), end after it) with `score`, having read `subs` before it. */
  async function student(k: string, score: number, readBefore: number, opts: { readAfter?: number } = {}) {
    const start = at(10_000);
    await seed([attempted(k, 1, start), finished(k, 1, score, at(20_000))]);
    await seed(SUBS.slice(0, readBefore).map((s) => completedSub(k, s.id, at(5_000))));
    await seed(
      SUBS.slice(readBefore, readBefore + (opts.readAfter ?? 0)).map((s) => completedSub(k, s.id, at(15_000))),
    );
  }

  it('AN-029: 6 readers (>= 80 %) and 5 others -> both groups, the average of each in a 5-point band', async () => {
    // readers: 5 of 5 (and 4 of 5 = exactly 80 %); scores 0.9, 0.8, 0.7, 0.7, 0.6, 0.734 -> mean 73.4 -> band 70
    const rs = [0.9, 0.8, 0.7, 0.7, 0.6, 0.734];
    for (const [i, s] of rs.entries()) await student(key(i + 1), s, i === 5 ? 4 : 5);
    // others: 3 of 5 (60 %), none; scores 1, 0.5, 0.5, 0.5, 0.5 -> mean 60 -> band 60
    for (const [i, s] of [1, 0.5, 0.5, 0.5, 0.5].entries()) await student(key(21 + i), s, i % 2 === 0 ? 3 : 0);
    const res = await impact();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expectShape('QuizStudyImpact', res.body);
    expect(res.body).toEqual({
      quizId: 'qz1',
      chapterId: CHAPTER,
      threshold: 0.8,
      readers: { count: 6, average: 70 },
      others: { count: 5, average: 60 },
    });
  });

  it('AN-029: 6 readers and 4 others -> both null (a small group would identify its members)', async () => {
    for (let i = 0; i < 6; i++) await student(key(i + 1), 0.8, 5);
    for (let i = 0; i < 4; i++) await student(key(21 + i), 0.5, 0);
    const res = await impact();
    expect(res.body).toEqual({ quizId: 'qz1', chapterId: CHAPTER, threshold: 0.8, readers: null, others: null });
  });

  it('reading after the attempt started does not make a reader; 3 of 5 subchapters is 60 %, below the threshold', async () => {
    for (let i = 0; i < 5; i++) await student(key(i + 1), 1, 3, { readAfter: 2 });
    for (let i = 0; i < 5; i++) await student(key(21 + i), 0.5, 5);
    const res = await impact();
    expect(res.body.readers).toEqual({ count: 5, average: 50 });
    expect(res.body.others).toEqual({ count: 5, average: 95 });
  });

  it('the first attempt is the basis: a better second attempt changes nothing', async () => {
    for (let i = 0; i < 5; i++) {
      await student(key(i + 1), 0.4, 5);
      await seed([attempted(key(i + 1), 2, at(30_000)), finished(key(i + 1), 2, 1, at(40_000))]);
    }
    for (let i = 0; i < 5; i++) await student(key(21 + i), 0.4, 0);
    const res = await impact();
    expect(res.body.readers).toEqual({ count: 5, average: 40 });
  });

  it('a student whose first attempt is still running (no completed record) is not counted', async () => {
    for (let i = 0; i < 5; i++) await student(key(i + 1), 0.8, 5);
    for (let i = 0; i < 5; i++) await student(key(21 + i), 0.8, 0);
    await seed([attempted(key(40), 1, at(10_000))]);
    const res = await impact();
    expect([res.body.readers.count, res.body.others.count]).toEqual([5, 5]);
  });

  it('bands: 100 % is the band 95, 99.9 % too, 0 % is 0', async () => {
    for (let i = 0; i < 5; i++) await student(key(i + 1), 1, 5);
    for (let i = 0; i < 5; i++) await student(key(21 + i), 0, 0);
    const res = await impact();
    expect([res.body.readers.average, res.body.others.average]).toEqual([95, 0]);
  });

  it('AN-052: a student with an objection is left out of both groups', async () => {
    for (let i = 0; i < 5; i++) await student(key(i + 1), 0.8, 5);
    for (let i = 0; i < 5; i++) await student(key(21 + i), 0.5, 0);
    await objection(key(1));
    const res = await impact();
    expect(res.body.readers).toBeNull();
    expect(res.body.others).toBeNull();
  });

  it('a quiz without a chapter cannot be compared: chapterId null and both null', async () => {
    sources.quizzes.set('qz2', { ownerId: 'alice', chapterId: null });
    const res = await impact(alice(), 'qz2');
    expect(res.body).toEqual({ quizId: 'qz2', chapterId: null, threshold: 0.8, readers: null, others: null });
  });

  it('R77/S7: no pseudonym and no individual score in the response', async () => {
    for (let i = 0; i < 6; i++) await student(key(i + 1), 0.8123, 5);
    for (let i = 0; i < 6; i++) await student(key(21 + i), 0.5123, 0);
    const text = JSON.stringify((await impact()).body);
    expect(text).not.toContain(key(1));
    expect(text).not.toContain('0.8123');
    expect(text).not.toContain('81.23');
  });

  describe('PV-5 (#229, ADR 0009 R87 amendment, ADR 0008 R77): study impact has no group or course filter', () => {
    /** 6 readers and 6 others: compared without a filter. */
    async function twelve() {
      for (let i = 0; i < 6; i++) await student(key(i + 1), 0.9, 5);
      for (let i = 0; i < 6; i++) await student(key(21 + i), 0.5, 0);
    }
    const asked = async (q: string) =>
      http()
        .get(`/api/analytics/quizzes/qz1/study-impact?${q}`)
        .set(await alice());

    it('as a regression: two groups that differ by one student give the same whole-quiz answer', async () => {
      await twelve();
      const whole = (await impact()).body;
      expect([whole.readers, whole.others]).toEqual([
        { count: 6, average: 90 },
        { count: 6, average: 50 },
      ]);
      // A filter the teacher controls (her group with / without one student) would difference that student's reading
      // out. The parameters are not in the contract: ignored like any unknown query parameter, never narrowing.
      for (const q of ['groupId=G-with-x', 'groupId=G-without-x', 'courseId=K-a', 'groupId=G-a&courseId=K-a']) {
        const res = await asked(q);
        expect(res.status, q).toBe(200);
        expect(res.body, q).toEqual(whole);
      }
    });

    it('a malformed or foreign id changes nothing either (no 400 / 403 / 404: nothing is looked up)', async () => {
      await twelve();
      const whole = (await impact()).body;
      for (const q of ['groupId=a%20b', 'groupId=G-foreign', 'courseId=K-foreign']) {
        const res = await asked(q);
        expect([res.status, res.body], q).toEqual([200, whole]);
      }
    });
  });

  it("AN-029: the quiz's owner and an admin may; another teacher 403; a student 403 ROLE_REQUIRED; unknown 404", async () => {
    expect((await impact(alice())).status).toBe(200);
    expect((await impact(admin())).status).toBe(200);
    expect((await impact(dana())).status).toBe(403);
    const student = await impact(bart());
    expect([student.status, student.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    expect((await impact(alice(), 'qz-unknown')).status).toBe(404);
    expect((await http().get('/api/analytics/quizzes/qz1/study-impact')).status).toBe(401);
  });
});

// ------------------------------------------------------------------------------------ matrix cells (generated)
describe('matrix cells of the three operations (S2)', () => {
  const ACTIONS = [
    { action: 'chapter.read-reach', url: `/api/analytics/chapters/${CHAPTER}/reach` },
    { action: 'model.read-problem-areas', url: '/api/analytics/models/m1/problem-areas' },
    { action: 'quiz.read-study-impact', url: '/api/analytics/quizzes/qz1/study-impact' },
  ];
  it('every cell of every action is exercised and answers what the matrix says', async () => {
    for (const { action, url } of ACTIONS) {
      const cells = matrix.actions.get(action)!.cells;
      // student: no cell (ROLE_REQUIRED); teacher: allow only when owner; admin: allow
      expect(Object.keys(cells).sort(), action).toEqual(['admin', 'teacher']);
      expect(cells.teacher?.effect, action).toBe('allow');
      expect(cells.teacher?.when?.length, action).toBe(1);
      expect(cells.admin?.effect, action).toBe('allow');
      expect(
        (
          await http()
            .get(url)
            .set(await alice())
        ).status,
        `${action} owner`,
      ).toBe(200);
      expect(
        (
          await http()
            .get(url)
            .set(await dana())
        ).status,
        `${action} foreign teacher`,
      ).toBe(403);
      expect(
        (
          await http()
            .get(url)
            .set(await bart())
        ).status,
        `${action} student`,
      ).toBe(403);
      expect(
        (
          await http()
            .get(url)
            .set(await admin())
        ).status,
        `${action} admin`,
      ).toBe(200);
    }
  });
});
