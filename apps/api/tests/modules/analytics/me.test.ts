import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { parse } from 'yaml';
import {
  cellCases,
  learnerKey,
  LearningEventPublisher,
  loadMatrix,
  ServiceKitModule,
  type LearningStatement,
  type Principal,
} from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { FlagsModule } from '../../../src/modules/flags';
import { AnalyticsMeController } from '../../../src/modules/analytics/me.controller';
import { MY_LEARNING_PROVIDERS } from '../../../src/modules/analytics/me.providers';
import { StudentAnalyticsSources, type ResultTextureQuestion } from '../../../src/modules/analytics/me-sources';
import { PREFERENCES_COLLECTION, STATEMENTS_COLLECTION } from '../../../src/modules/analytics/statements';

// AN-6 ("Moje studium", ADR 0008 R76, R77; AN-030 … AN-033, S3, S8): the student's own summary from seeded
// `analytics_statements`. Real guard, real matrix, real Mongo with the real migrations; what the other modules know
// (reading counts, quiz names, chapter access, the texture questions of a result that may show the key, area names) is
// a fake of the one port analytics owns. The reveal rule itself is tested in assessment (results.test.ts).

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();
const TEST_KEY = 'mish-test-learner-key-0000000000000000';
const keyOf = (sub: string): string => learnerKey(sub, TEST_KEY);
/** Canary: an area name must reach a student only through the R47 gate. */
const CANARY = 'KANAREK-OBLAST';
// The key token of a texture question is the area's stable id (ADR 0009 R88, AN-065).
const RED = 'area-red';
const BLUE = 'area-blue';
const GREEN = 'area-green';
const GONE = 'area-gone';

class FakeSources extends StudentAnalyticsSources {
  counts = { inProgress: 0, completed: 0 };
  quizzesNow = new Map<string, { name: string; chapterId: string | null }>();
  readable = new Map<string, string>();
  /** quizId → texture questions of the result, only for quizzes whose result may show the key. */
  revealed = new Map<string, ResultTextureQuestion[]>();
  names = new Map<string, Map<string, string>>();
  models = new Map<string, string>();
  principals: Principal[] = [];
  picks: { quizId: string; attempt: number }[][] = [];
  async readingCounts(principal: Principal) {
    this.principals.push(principal);
    return this.counts;
  }
  async quizzes(ids: readonly string[]) {
    return new Map(ids.flatMap((id) => (this.quizzesNow.has(id) ? [[id, this.quizzesNow.get(id)!] as const] : [])));
  }
  async readableChapters(_p: Principal, ids: readonly string[]) {
    return new Map(ids.flatMap((id) => (this.readable.has(id) ? [[id, this.readable.get(id)!] as const] : [])));
  }
  async revealedTextureQuestions(_p: Principal, picks: readonly { quizId: string; attempt: number }[]) {
    this.picks.push([...picks]);
    return new Map(
      picks.flatMap((p) => (this.revealed.has(p.quizId) ? [[p.quizId, this.revealed.get(p.quizId)!] as const] : [])),
    );
  }
  /** quizId → the verdict of the last result; a quiz without one is judged as stored without a limit. */
  passed = new Map<string, { passed: boolean; passPercent: number }>();
  async passedResults(_p: Principal, picks: readonly { quizId: string; attempt: number }[]) {
    return new Map(
      picks.flatMap((p) => (this.passed.has(p.quizId) ? [[p.quizId, this.passed.get(p.quizId)!] as const] : [])),
    );
  }
  async areaNames(modelId: string, textureId: string) {
    return this.names.get(`${modelId}/${textureId}`) ?? null;
  }
  async modelNames(ids: readonly string[]) {
    return new Map(ids.flatMap((id) => (this.models.has(id) ? [[id, this.models.get(id)!] as const] : [])));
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
    controllers: [AnalyticsMeController],
    providers: [
      ...MY_LEARNING_PROVIDERS,
      { provide: StudentAnalyticsSources, useValue: sources },
      { provide: LearningEventPublisher, useValue: { learnerKeyOf: keyOf } },
    ],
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
  sources.counts = { inProgress: 0, completed: 0 };
  sources.quizzesNow = new Map([['qz1', { name: 'Kvíz o mozku', chapterId: 'ch1' }]]);
  sources.readable = new Map([['ch1', 'Mozek']]);
  sources.revealed = new Map();
  sources.passed = new Map();
  sources.names = new Map([
    [
      'm1/t1',
      new Map([
        [RED, CANARY],
        [BLUE, 'Krk'],
        [GREEN, 'Čelo'],
      ]),
    ],
  ]);
  sources.models = new Map([['m1', 'Model mozku']]);
  sources.principals = [];
  sources.picks = [];
});

const http = () => request(app.getHttpServer());
const as = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await issuer.token({ sub, roles })}` });
const bart = () => as('bart', ['student']);
const erik = () => as('erik', ['student']);
const summary = async (who = bart(), query = '') =>
  http()
    .get(`/api/analytics/me/summary${query}`)
    .set(await who);

// -------------------------------------------------------------------------------------------------- seeding
const NOW = Date.now() + 60_000; // at or after the real time: the TTL monitor never removes what a test counts
const at = (offsetMs: number) => new Date(NOW + offsetMs);
let seq = 0;
type Q = { id: string; o: 'correct' | 'incorrect' | 'unanswered'; key?: string[] };
async function completed(
  sub: string,
  quizId: string,
  score: number,
  over: { attempt?: number; ts?: Date; q?: Q[] } = {},
): Promise<void> {
  const doc: LearningStatement = {
    _id: `st-${++seq}`,
    k: keyOf(sub),
    v: 'completed',
    o: { t: 'quiz', id: quizId },
    r: { completion: 'submitted', score, ...(over.q === undefined ? {} : { q: over.q }) },
    c: { quizId, chapterId: 'ch1', attempt: over.attempt ?? 1, src: 'server', rel: 'test' },
    ts: over.ts ?? at(0),
    stored: new Date(),
  };
  await t.db.collection<LearningStatement>(STATEMENTS_COLLECTION).insertOne(doc);
}
/** `n` other students with one result each of `quizId`, scores spread around `mean`. */
async function cohort(n: number, quizId: string, scores: number[], from = 1): Promise<void> {
  for (let i = 0; i < n; i++) await completed(`peer-${from + i}`, quizId, scores[i % scores.length]!);
}
const objection = (sub: string) =>
  t.db.collection(PREFERENCES_COLLECTION).insertOne({ _id: keyOf(sub) as never, objection: true, updated: new Date() });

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

// ---------------------------------------------------------------------------------------------------- AN-030
describe("AN-030: Moje studium is the caller's own, the pseudonym comes from the token", () => {
  it('AN-030: bart sees only his results, erik only his; a user id or a pseudonym in the query changes nothing', async () => {
    await completed('bart', 'qz1', 0.4);
    sources.quizzesNow.set('qz2', { name: 'Kvíz o srdci', chapterId: null });
    await completed('erik', 'qz2', 0.3);
    const own = await summary();
    expect(own.status).toBe(200);
    expect(own.body.weakSpots.map((w: { quizId: string }) => w.quizId)).toEqual(['qz1']);
    expect(own.body.quizAverages.map((q: { quizId: string }) => q.quizId)).toEqual(['qz1']);
    const others = await summary(erik());
    expect(others.body.weakSpots.map((w: { quizId: string }) => w.quizId)).toEqual(['qz2']);
    const spoof = await summary(bart(), `?userId=erik&sub=erik&k=${keyOf('erik')}&learnerKey=${keyOf('erik')}`);
    expect(spoof.body).toEqual(own.body);
    expect(JSON.stringify(own.body)).not.toContain(keyOf('bart'));
    expect(JSON.stringify(own.body)).not.toContain(keyOf('erik'));
  });

  it("AN-030: the reading counts and the reveal are asked for the caller's own principal, never another user", async () => {
    await completed('bart', 'qz1', 0.4);
    await summary();
    expect(sources.principals.map((p) => p.sub)).toEqual(['bart']);
  });

  it("AN-030: a teacher and an admin get their own (empty) summary, never a student's; anonymous is 401", async () => {
    await completed('bart', 'qz1', 0.4);
    for (const who of [as('alice', ['teacher']), as('carol', ['admin'])]) {
      const res = await summary(who);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        chapters: { inProgress: 0, completed: 0 },
        weakSpots: [],
        recommendations: [],
        quizAverages: [],
      });
    }
    expect((await http().get('/api/analytics/me/summary')).status).toBe(401);
  });

  it('AN-030: the controller fails closed when the matrix would grant the operation under another condition', () => {
    const controller = new AnalyticsMeController({ summary: async () => ({}) } as never);
    const principal = { sub: 'bart', roles: new Set(['student' as const]) };
    expect(() => controller.summary({ unrestricted: true, anyOf: [] } as never, principal)).toThrow(
      /only the condition/,
    );
    expect(() =>
      controller.summary({ unrestricted: false, anyOf: [{ when: ['owner'] }] } as never, principal),
    ).toThrow();
    expect(() =>
      controller.summary({ unrestricted: false, anyOf: [{ when: ['self'] }] } as never, principal),
    ).not.toThrow();
  });

  it('AN-030: the reading counts of chapters come from the chapters port', async () => {
    sources.counts = { inProgress: 3, completed: 2 };
    expect((await summary()).body.chapters).toEqual({ inProgress: 3, completed: 2 });
  });
});

// ---------------------------------------------------------------------------------------------------- AN-031
describe('AN-031: a weak spot is a quiz whose LAST result is below 60 %', () => {
  it('AN-031: 55 % is a weak spot, 60 % is not, and a value just below 60 % is one too; lowest first', async () => {
    for (const [id, score] of [
      ['a', 0.55],
      ['b', 0.6],
      ['c', 0.59999],
      ['d', 0.2],
      ['e', 0.59],
    ] as const) {
      sources.quizzesNow.set(id, { name: `Kvíz ${id}`, chapterId: null });
      await completed('bart', id, score);
    }
    const res = await summary();
    expect(res.body.weakSpots.map((w: { quizId: string; percentage: number }) => [w.quizId, w.percentage])).toEqual([
      ['d', 20],
      ['a', 55],
      ['e', 59],
      ['c', expect.closeTo(59.999, 9)],
    ]);
    // every quiz with a result has its line (own result), weak or not
    expect(res.body.quizAverages.map((q: { quizId: string }) => q.quizId).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('ASM-045: the number is sent unrounded, so it is rounded once: 86 of 103 points is 83 %, never 84 %', async () => {
    sources.quizzesNow.set('a', { name: 'Kvíz a', chapterId: null });
    await completed('bart', 'a', 86 / 103);
    const { own } = (await summary()).body.quizAverages[0] as { own: number };
    expect(own).toBeCloseTo((86 / 103) * 100, 9);
    expect(Math.round(own)).toBe(83);
  });

  it('ASM-075: the limit of the attempt decides, and a failed result never reads as the limit', async () => {
    for (const [id, score, passPercent, passed] of [
      ['a', 0.82, 80, true],
      ['b', 0.92, 95, false],
      ['c', 0.3, 20, true],
      ['d', 5999 / 9999, 60, false],
    ] as const) {
      sources.quizzesNow.set(id, { name: `Kvíz ${id}`, chapterId: null });
      sources.passed.set(id, { passed, passPercent });
      await completed('bart', id, score);
    }
    const res = await summary();
    expect(res.body.weakSpots.map((w: { quizId: string; percentage: number }) => [w.quizId, w.percentage])).toEqual([
      ['d', expect.closeTo((5999 / 9999) * 100, 9)],
      ['b', 92],
    ]);
    expect(res.body.weakSpots[1].passPercent).toBe(95);
  });

  it('AN-031: only the last result counts: weak then good is not weak, good then weak is', async () => {
    sources.quizzesNow.set('qz2', { name: 'Kvíz o srdci', chapterId: null });
    await completed('bart', 'qz1', 0.3, { attempt: 1, ts: at(0) });
    await completed('bart', 'qz1', 0.9, { attempt: 2, ts: at(1000) });
    await completed('bart', 'qz2', 0.9, { attempt: 1, ts: at(0) });
    await completed('bart', 'qz2', 0.4, { attempt: 2, ts: at(1000) });
    const res = await summary();
    expect(res.body.weakSpots.map((w: { quizId: string }) => w.quizId)).toEqual(['qz2']);
    expect(res.body.quizAverages.find((q: { quizId: string }) => q.quizId === 'qz1').own).toBe(90);
  });

  it('AN-031: a deleted quiz is left out; at most 20 weak spots, each quiz once', async () => {
    for (let i = 0; i < 25; i++) {
      sources.quizzesNow.set(`w${i}`, { name: `W${i}`, chapterId: null });
      await completed('bart', `w${i}`, 0.1 + i / 100);
    }
    await completed('bart', 'gone', 0.1);
    const res = await summary();
    expect(res.body.weakSpots).toHaveLength(20);
    expect(res.body.weakSpots.map((w: { quizId: string }) => w.quizId)).not.toContain('gone');
    expect(res.body.quizAverages.map((q: { quizId: string }) => q.quizId)).not.toContain('gone');
  });

  it('AN-031: the chapter of a weak spot is named only when the student may read it now (D7)', async () => {
    await completed('bart', 'qz1', 0.4);
    const open = (await summary()).body;
    expect(open.weakSpots[0]).toEqual({
      passPercent: 60,
      quizId: 'qz1',
      quizName: 'Kvíz o mozku',
      percentage: 40,
      chapterId: 'ch1',
      chapterName: 'Mozek',
    });
    expect(open.recommendations).toEqual([{ kind: 'chapter', quizId: 'qz1', chapterId: 'ch1', chapterName: 'Mozek' }]);
    sources.readable = new Map();
    const hidden = (await summary()).body;
    expect(hidden.weakSpots[0]).toEqual({ quizId: 'qz1', quizName: 'Kvíz o mozku', percentage: 40, passPercent: 60 });
    expect(hidden.recommendations).toEqual([]);
    expect(JSON.stringify(hidden)).not.toContain('Mozek"');
    sources.quizzesNow.set('qz1', { name: 'Kvíz o mozku', chapterId: null });
    expect((await summary()).body.recommendations).toEqual([]);
  });

  it("AN-031 (#316): a chapter is recommended once, at its weakest quiz's place and with that quiz's id", async () => {
    sources.quizzesNow.set('qz2', { name: 'Kvíz o srdci', chapterId: 'ch2' });
    sources.quizzesNow.set('qz3', { name: 'Kvíz o mozku 2', chapterId: 'ch1' });
    sources.readable.set('ch2', 'Srdce');
    await completed('bart', 'qz1', 0.2);
    await completed('bart', 'qz2', 0.3);
    await completed('bart', 'qz3', 0.4);
    const res = (await summary()).body;
    // both quizzes of ch1 stay weak spots with their chapter; only the advice is not repeated
    expect(res.weakSpots.map((w: { quizId: string; chapterId?: string }) => [w.quizId, w.chapterId])).toEqual([
      ['qz1', 'ch1'],
      ['qz2', 'ch2'],
      ['qz3', 'ch1'],
    ]);
    expect(res.recommendations).toEqual([
      { kind: 'chapter', quizId: 'qz1', chapterId: 'ch1', chapterName: 'Mozek' },
      { kind: 'chapter', quizId: 'qz2', chapterId: 'ch2', chapterName: 'Srdce' },
    ]);
    expectShape('LearningSummary', res);
  });

  it('AN-031 (#316): the slot a repeated chapter would take goes to the next recommendation', async () => {
    // 20 weak quizzes (the most): w0 and w1 share chapter c0, the others have a chapter each; the weakest-last w19
    // shows the key and brings 2 areas. Repeated: 20 chapter tips fill all 20 slots. Once: 19 chapters + 1 area.
    for (let i = 0; i < 20; i++) {
      const chapterId = i === 1 ? 'c0' : `c${i}`;
      sources.quizzesNow.set(`w${i}`, { name: `W${i}`, chapterId });
      sources.readable.set(chapterId, `Kapitola ${chapterId}`);
      await completed(
        'bart',
        `w${i}`,
        0.1 + i / 100,
        i === 19 ? { q: [{ id: 'qa', o: 'incorrect', key: [RED] }] } : {},
      );
    }
    sources.revealed.set('w19', [{ questionId: 'qa', modelId: 'm1', textureId: 't1' }]);
    const recs = (await summary()).body.recommendations as { kind: string; quizId: string; chapterId?: string }[];
    expect(recs).toHaveLength(20);
    const chapters = recs.filter((r) => r.kind === 'chapter').map((r) => r.chapterId);
    expect(chapters).toHaveLength(19);
    expect(new Set(chapters).size).toBe(19);
    expect(recs.at(-1)).toEqual({
      kind: 'model-area',
      quizId: 'w19',
      area: { modelId: 'm1', modelName: 'Model mozku', areaName: CANARY },
    });
  });
});

// ---------------------------------------------------------------------------------------------------- AN-032
describe('AN-032 (R47, S8): an area is named only for a result that may show the correct answers', () => {
  const texture: Q[] = [
    { id: 'qa', o: 'incorrect', key: [RED] },
    { id: 'qb', o: 'correct', key: [GREEN] },
    { id: 'qc', o: 'unanswered', key: [BLUE] },
    { id: 'qd', o: 'incorrect', key: ['o1-2'] },
  ];
  const asked: ResultTextureQuestion[] = ['qa', 'qb', 'qc'].map((questionId) => ({
    questionId,
    modelId: 'm1',
    textureId: 't1',
  }));

  it('AN-032: a quiz that shows correct answers: the missed areas (wrong or unanswered) are named, with the model, and recommended', async () => {
    await completed('bart', 'qz1', 0.4, { attempt: 3, q: texture });
    sources.revealed.set('qz1', asked);
    const res = (await summary()).body;
    expect(res.weakSpots[0].areas).toEqual([
      { modelId: 'm1', modelName: 'Model mozku', areaName: CANARY },
      { modelId: 'm1', modelName: 'Model mozku', areaName: 'Krk' },
    ]);
    expect(res.recommendations).toEqual([
      { kind: 'chapter', quizId: 'qz1', chapterId: 'ch1', chapterName: 'Mozek' },
      { kind: 'model-area', quizId: 'qz1', area: { modelId: 'm1', modelName: 'Model mozku', areaName: CANARY } },
      { kind: 'model-area', quizId: 'qz1', area: { modelId: 'm1', modelName: 'Model mozku', areaName: 'Krk' } },
    ]);
    expect(sources.picks.at(-1)).toEqual([{ quizId: 'qz1', attempt: 3 }]);
    expectShape('LearningSummary', res);
  });

  it('AN-032: a quiz that does not show correct answers: no area name, no model, no colour, only the chapter', async () => {
    await completed('bart', 'qz1', 0.4, { attempt: 1, q: texture });
    // sources.revealed stays empty: the result may not show the key
    const res = (await summary()).body;
    expect(res.weakSpots[0]).not.toHaveProperty('areas');
    expect(res.recommendations).toEqual([{ kind: 'chapter', quizId: 'qz1', chapterId: 'ch1', chapterName: 'Mozek' }]);
    const text = JSON.stringify(res);
    for (const leak of [CANARY, 'Krk', 'Čelo', 'Model mozku', RED, BLUE, GREEN, 'm1', 't1'])
      expect(text).not.toContain(leak);
    expectShape('LearningSummary', res);
  });

  it('AN-032: one quiz may show and another may not: only the first one gets areas', async () => {
    sources.quizzesNow.set('qz2', { name: 'Kvíz o srdci', chapterId: null });
    await completed('bart', 'qz1', 0.4, { q: texture });
    await completed('bart', 'qz2', 0.3, { q: texture });
    sources.revealed.set('qz1', asked);
    const res = (await summary()).body;
    const byQuiz = Object.fromEntries(res.weakSpots.map((w: { quizId: string }) => [w.quizId, w]));
    expect(byQuiz['qz1']).toHaveProperty('areas');
    expect(byQuiz['qz2']).not.toHaveProperty('areas');
    expect(
      res.recommendations.filter(
        (r: { kind: string; quizId: string }) => r.kind === 'model-area' && r.quizId === 'qz2',
      ),
    ).toEqual([]);
  });

  it("AN-031 (#316): an area of a model is recommended once, at its weakest quiz's place; the next tip takes the slot", async () => {
    sources.quizzesNow.set('qz2', { name: 'Kvíz o srdci', chapterId: null });
    const red: Q[] = [{ id: 'qa', o: 'incorrect', key: [RED] }];
    await completed('bart', 'qz1', 0.4, { q: red });
    await completed('bart', 'qz2', 0.3, { q: red });
    sources.revealed.set('qz1', [asked[0]!]);
    sources.revealed.set('qz2', [asked[0]!]);
    const res = (await summary()).body;
    // both weak spots still name the area they missed; only the advice is not repeated
    for (const w of res.weakSpots)
      expect(w.areas).toEqual([{ modelId: 'm1', modelName: 'Model mozku', areaName: CANARY }]);
    expect(res.recommendations).toEqual([
      { kind: 'model-area', quizId: 'qz2', area: { modelId: 'm1', modelName: 'Model mozku', areaName: CANARY } },
      { kind: 'chapter', quizId: 'qz1', chapterId: 'ch1', chapterName: 'Mozek' },
    ]);
    expectShape('LearningSummary', res);
  });

  it('AN-031 (#316): the per-quiz cap counts area tips after the repeats are left out, so the next area gets the slot', async () => {
    // A (20 %) misses X, Y; B (30 %) misses X, Y, Z: X and Y are A's tips, B's two are X, Y left out, then Z
    sources.quizzesNow.set('qz2', { name: 'Kvíz o srdci', chapterId: null });
    const miss = (ids: string[]): Q[] =>
      ids.map((id) => texture.find((q) => q.id === id)!).map((q) => ({ ...q, o: 'incorrect' }));
    await completed('bart', 'qz1', 0.2, { q: miss(['qa', 'qc']) });
    await completed('bart', 'qz2', 0.3, { q: miss(['qa', 'qc', 'qb']) });
    sources.revealed.set('qz1', asked);
    sources.revealed.set('qz2', asked);
    const area = (areaName: string) => ({ modelId: 'm1', modelName: 'Model mozku', areaName });
    expect((await summary()).body.recommendations).toEqual([
      { kind: 'chapter', quizId: 'qz1', chapterId: 'ch1', chapterName: 'Mozek' },
      { kind: 'model-area', quizId: 'qz1', area: area(CANARY) },
      { kind: 'model-area', quizId: 'qz1', area: area('Krk') },
      { kind: 'model-area', quizId: 'qz2', area: area('Čelo') },
    ]);
  });

  it('AN-031: one quiz that misses 3 areas gives at most 2 area tips', async () => {
    await completed('bart', 'qz1', 0.2, {
      q: texture.filter((q) => q.id !== 'qd').map((q) => ({ ...q, o: 'incorrect' })),
    });
    sources.revealed.set('qz1', asked);
    const res = (await summary()).body;
    expect(res.weakSpots[0].areas).toHaveLength(3);
    expect(
      res.recommendations
        .filter((r: { kind: string }) => r.kind === 'model-area')
        .map((r: { area: { areaName: string } }) => r.area.areaName),
    ).toEqual([CANARY, 'Čelo']);
  });

  it('AN-031 (#316): the same area name in two models is two areas, each with its tip', async () => {
    sources.quizzesNow.set('qz2', { name: 'Kvíz o srdci', chapterId: null });
    sources.names.set('m2/t2', new Map([[RED, CANARY]]));
    sources.models.set('m2', 'Model srdce');
    const red: Q[] = [{ id: 'qa', o: 'incorrect', key: [RED] }];
    await completed('bart', 'qz1', 0.2, { q: red });
    await completed('bart', 'qz2', 0.3, { q: red });
    sources.revealed.set('qz1', [{ questionId: 'qa', modelId: 'm1', textureId: 't1' }]);
    sources.revealed.set('qz2', [{ questionId: 'qa', modelId: 'm2', textureId: 't2' }]);
    expect((await summary()).body.recommendations.filter((r: { kind: string }) => r.kind === 'model-area')).toEqual([
      { kind: 'model-area', quizId: 'qz1', area: { modelId: 'm1', modelName: 'Model mozku', areaName: CANARY } },
      { kind: 'model-area', quizId: 'qz2', area: { modelId: 'm2', modelName: 'Model srdce', areaName: CANARY } },
    ]);
  });

  it('AN-032: an area the model no longer has, or whose model has no name, is left out, never guessed', async () => {
    await completed('bart', 'qz1', 0.4, { q: [{ id: 'qe', o: 'incorrect', key: [GONE] }, ...texture] });
    sources.revealed.set('qz1', [...asked, { questionId: 'qe', modelId: 'm1', textureId: 't1' }]);
    expect((await summary()).body.weakSpots[0].areas.map((a: { areaName: string }) => a.areaName)).toEqual([
      CANARY,
      'Krk',
    ]);
    sources.models = new Map();
    expect((await summary()).body.weakSpots[0]).not.toHaveProperty('areas');
  });

  it('AN-032: a question that is not a texture question of the result, a key that is no area id or a repeated area adds nothing', async () => {
    await completed('bart', 'qz1', 0.4, {
      q: [
        { id: 'qd', o: 'incorrect', key: ['o1-2'] },
        { id: 'qa', o: 'incorrect', key: [RED] },
        { id: 'qa2', o: 'incorrect', key: [RED] },
        // a colour token (a statement from before PV-6) is not an area id: never looked up
        { id: 'qa3', o: 'incorrect', key: ['#ca1a1a'] },
      ],
    });
    sources.names.get('m1/t1')!.set('#ca1a1a', 'Barva');
    sources.revealed.set('qz1', [
      { questionId: 'qa', modelId: 'm1', textureId: 't1' },
      { questionId: 'qa2', modelId: 'm1', textureId: 't1' },
      { questionId: 'qa3', modelId: 'm1', textureId: 't1' },
    ]);
    expect((await summary()).body.weakSpots[0].areas).toEqual([
      { modelId: 'm1', modelName: 'Model mozku', areaName: CANARY },
    ]);
  });
});

// ---------------------------------------------------------------------------------------------------- AN-033
describe('AN-033 (S3): the average of a quiz only from 5 students, as a band, never a rank', () => {
  it("AN-033: 4 students: cohort null (the threshold is the server's); 5 students: the band appears", async () => {
    await completed('bart', 'qz1', 0.7);
    await cohort(3, 'qz1', [0.8]);
    let res = (await summary()).body;
    expect(res.quizAverages).toEqual([
      { quizId: 'qz1', quizName: 'Kvíz o mozku', own: 70, passPercent: 60, cohort: null },
    ]);
    await cohort(1, 'qz1', [0.8], 10);
    res = (await summary()).body;
    expect(res.quizAverages[0].cohort).toBe(75);
  });

  it('AN-033: 6 students with the mean 81.2 % show the band 80, never the exact mean; 100 % is the band 95', async () => {
    await completed('bart', 'qz1', 0.9);
    await cohort(5, 'qz1', [0.5, 0.9, 0.9, 0.91, 0.84], 1);
    // (90 + 50 + 90 + 90 + 91 + 84) / 6 = 82.5 -> band 80
    expect((await summary()).body.quizAverages[0].cohort).toBe(80);
    await t.db.collection(STATEMENTS_COLLECTION).deleteMany({});
    await completed('bart', 'qz1', 1);
    await cohort(5, 'qz1', [1]);
    expect((await summary()).body.quizAverages[0].cohort).toBe(95);
  });

  it('AN-033: students count once, with their last result: 5 results of 3 students are not 5 students', async () => {
    await completed('bart', 'qz1', 0.7);
    for (const sub of ['p1', 'p2']) {
      await completed(sub, 'qz1', 0.2, { attempt: 1, ts: at(0) });
      await completed(sub, 'qz1', 0.8, { attempt: 2, ts: at(1000) });
      await completed(sub, 'qz1', 0.8, { attempt: 3, ts: at(2000) });
    }
    expect((await summary()).body.quizAverages[0].cohort).toBeNull();
    await completed('p3', 'qz1', 0.8);
    await completed('p4', 'qz1', 0.8);
    // 5 students; the mean of LAST results: (70 + 80 × 4) / 5 = 78 -> 75 (a mean over all results would be lower)
    expect((await summary()).body.quizAverages[0].cohort).toBe(75);
  });

  it('AN-052: students with an objection do not count towards the average (5 with one objector = 4 = nothing)', async () => {
    await completed('bart', 'qz1', 0.7);
    await cohort(4, 'qz1', [0.8]);
    expect((await summary()).body.quizAverages[0].cohort).toBe(75);
    await objection('peer-1');
    expect((await summary()).body.quizAverages[0].cohort).toBeNull();
  });

  it("AN-052: the objecting student's own summary is still theirs to see", async () => {
    await completed('bart', 'qz1', 0.4);
    await objection('bart');
    expect((await summary()).body.weakSpots).toHaveLength(1);
  });

  it("AN-033: the answer has no rank, percentile or other student's data, and fits the contract", async () => {
    await completed('bart', 'qz1', 0.4);
    await cohort(8, 'qz1', [0.5, 0.9]);
    const res = (await summary()).body;
    expect(Object.keys(res.quizAverages[0]).sort()).toEqual(['cohort', 'own', 'passPercent', 'quizId', 'quizName']);
    expect(JSON.stringify(res)).not.toMatch(/rank|percentile|peer-/i);
    expectShape('LearningSummary', res);
  });
});

describe('analytics.read-own: every matrix cell over HTTP (generated)', () => {
  const cases = cellCases(matrix, 'getMyLearningSummary');
  it('covers every role of analytics.read-own', () => {
    expect(new Set(cases.map((c) => c.role))).toEqual(new Set(['student', 'teacher', 'admin']));
  });
  // `self` is a filter here (like listMyAttempts, ASM-065): the denied case never answers 403/404, it answers with the
  // caller's own data, so the record that belongs to somebody else must simply not be in it.
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const roles = c.role === 'student' ? ['student'] : ['student', c.role];
    const sub = `${c.role}-sub`;
    await completed(c.resource(sub).userId ?? 'someone-else', 'qz1', 0.4);
    const res = await summary(as(sub, roles));
    expect(res.status).toBe(200);
    expect(res.body.weakSpots.some((w: { quizId: string }) => w.quizId === 'qz1')).toBe(c.expected.allowed);
  });
});
