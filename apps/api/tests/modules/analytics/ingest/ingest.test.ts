import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { defaultFlagValues, type FlagName } from '@mish/flags';
import type { ServerFlags } from '@mish/flags/server';
import { cellCases, learnerKey, loadConfig, loadMatrix, type LearningStatement } from '@mish/service-kit';
import { captureLogger, createTestIssuer, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { AppModule } from '../../../../src/app.module';
import { configureApp, createExpress } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { FEATURE_FLAGS } from '../../../../src/modules/flags';
import { PREFERENCES_COLLECTION, STATEMENTS_COLLECTION } from '../../../../src/modules/analytics/statements';
import { LEARNING_LIMITS, type LearningLimits } from '../../../../src/modules/analytics/ingest/rate-limit';

// POST /api/learning-events (AN-7, AN-040…AN-046, AN-012, AN-050, ADR 0008 R71/R74/R78/R79/R81) in the whole app
// (AppModule, real matrix and guard, real chapters/models/assessment public APIs) over a Testcontainers replica set
// into which chapters, models and attempts are written directly. Flags and limits are swapped per test.

const KEY = 'mish-test-learner-key-0000000000000000';
const RELEASE = '1.4.0';
const matrix = loadMatrix();

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const log = captureLogger();
const flags = { collect: true, readingTime: true };
let clock = 1_000_000;
const limits: { -readonly [K in keyof LearningLimits]: LearningLimits[K] } = {
  perUser: 120,
  perProcess: 6_000,
  windowMs: 60_000,
  now: () => clock,
};

const CH = 'ch-read';
const CH_DRAFT = 'ch-draft';
const MODEL = new ObjectId().toHexString();
const MODEL_DRAFT = new ObjectId().toHexString();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
  issuer = await createTestIssuer();
  const config = loadConfig({
    NODE_ENV: 'test',
    OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
    OIDC_JWKS_URI: 'http://127.0.0.1:9/auth/realms/mish/protocol/openid-connect/certs',
    MONGO_URL: t.url,
    WORKERS_ENABLED: 'false',
    ANALYTICS_LEARNER_KEY: KEY,
  });
  const ref = await Test.createTestingModule({
    imports: [
      AppModule.register({ config, keys: issuer.keys, logger: log.logger }, { commit: 'dev' }, defaultFlagValues()),
    ],
  })
    .overrideProvider(FEATURE_FLAGS)
    .useValue({
      isEnabled: async (name: FlagName) =>
        name === 'analytics.collect'
          ? flags.collect
          : name === 'analytics.reading-time'
            ? flags.readingTime
            : defaultFlagValues()[name],
      webValues: () => ({}) as never,
      client: undefined as never,
    } satisfies ServerFlags)
    .overrideProvider(LEARNING_LIMITS)
    .useValue(limits)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
  const now = new Date();
  const h = (id: string, level: number, text: string) => ({ id, type: 'header', data: { text, level } });
  const chapter = (id: string, state: 'published' | 'draft') => ({
    _id: id,
    name: id,
    nameKey: id,
    description: null,
    content: {
      blocks: [
        { id: 'p0', type: 'paragraph', data: { text: 'Úvod' } },
        h('s-1', 1, 'Mozek'),
        h('s-2', 1, 'Lebka'),
        h('h2-a', 2, 'Část'),
      ],
    },
    mainModelId: null,
    subchapterModels: [],
    modelIds: [],
    state,
    ownerId: 'alice',
    creatorId: 'alice',
    creatorName: null,
    created: now,
    updated: now,
    version: 1,
    accessGrants: [
      {
        id: 'g-all',
        target: { type: 'all-authenticated' },
        validFrom: null,
        validTo: null,
        origin: { type: 'direct' },
        creatorId: 'alice',
        created: now,
      },
    ],
  });
  await t.db.collection('chapters').insertMany([chapter(CH, 'published'), chapter(CH_DRAFT, 'draft')] as never[]);
  const model = (id: string, state: 'published' | 'draft') => ({
    _id: new ObjectId(id),
    name: 'Mozek',
    nameKey: 'mozek',
    state,
    version: 3,
    ownerId: 'alice',
    files: { id: 'f-1' },
    viewerFileId: 'f-1v',
    mainTexture: { id: 'tex-main', textureFileId: 'tf-1', isPrimary: true },
    otherTextures: [{ id: 'tex-areas', textureFileId: 'tf-2' }],
  });
  await t.db
    .collection('models_models')
    .insertMany([model(MODEL, 'published'), model(MODEL_DRAFT, 'draft')] as never[]);
});
afterAll(async () => {
  await app?.close();
  await t?.close();
});
beforeEach(async () => {
  flags.collect = true;
  flags.readingTime = true;
  clock += 10 * 60_000; // a fresh limit window for every test
  limits.perUser = 120;
  limits.perProcess = 6_000;
  for (const c of [STATEMENTS_COLLECTION, PREFERENCES_COLLECTION, 'assessment_attempts'])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const statements = () => t.db.collection<LearningStatement>(STATEMENTS_COLLECTION);
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const bart = () => auth('bart-sub', ['student']);
const dwell = (over: Record<string, unknown> = {}) => ({
  kind: 'subchapter-dwell',
  chapterId: CH,
  subchapterId: 's-1',
  durationMs: 42_000,
  ...over,
});
const view = (over: Record<string, unknown> = {}) => ({
  kind: 'model-view',
  modelId: MODEL,
  durationMs: 90_000,
  rot: 12,
  zoom: 3,
  tex: 1,
  ...over,
});
const pick = (over: Record<string, unknown> = {}) => ({
  kind: 'area-select',
  modelId: MODEL,
  textureId: 'tex-areas',
  uv: [0.5, 0.25],
  context: 'model',
  ...over,
});
async function send(
  events: unknown[],
  who: Record<string, string> | Promise<Record<string, string>> = bart(),
  extra = {},
) {
  return http()
    .post('/api/learning-events')
    .set(await who)
    .send({ release: RELEASE, events, ...extra });
}

describe('AN-040…AN-042: who may send and what', () => {
  it('AN-040: without a token 401, nothing written; identity is never taken from the body', async () => {
    const res = await http()
      .post('/api/learning-events')
      .send({ release: RELEASE, events: [dwell()] });
    expect(res.status).toBe(401);
    expect(await statements().countDocuments()).toBe(0);
  });

  it('AN-040: a body with learnerKey (batch or event) or any unknown field → 400, nothing written', async () => {
    for (const body of [
      { release: RELEASE, events: [dwell()], learnerKey: 'AAAAAAAAAAAAAAAAAAAAAA' },
      { release: RELEASE, events: [dwell({ learnerKey: 'AAAAAAAAAAAAAAAAAAAAAA' })] },
      { release: RELEASE, events: [dwell({ ts: '2020-01-01T00:00:00Z' })] },
      { release: 'not a release', events: [dwell()] },
    ]) {
      const res = await http()
        .post('/api/learning-events')
        .set(await bart())
        .send(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code).toBe('REQUEST_INVALID');
    }
    expect(await statements().countDocuments()).toBe(0);
  });

  it('AN-041: a T1 verb or object from the browser (kind completed/attempted, a quiz object) → 400', async () => {
    for (const event of [
      { kind: 'completed', quizId: 'quiz-1' },
      { kind: 'attempted', quizId: 'quiz-1' },
      { ...dwell(), kind: 'quiz-completed' },
      { ...dwell(), kind: 'completed' },
      { v: 'completed', o: { t: 'quiz', id: 'quiz-1' } },
    ])
      expect((await send([event])).status, JSON.stringify(event)).toBe(400);
    expect(await statements().countDocuments()).toBe(0);
  });

  it('AN-042: 1–20 events per batch; 21 → 400 and 0 → 400; a body over 8 kB → 413 before anything', async () => {
    expect((await send(Array.from({ length: 21 }, () => dwell()))).status).toBe(400);
    expect((await send([])).status).toBe(400);
    const big = await http()
      .post('/api/learning-events')
      .set(await bart())
      .set('Content-Type', 'application/json')
      .send(`{"release":"${RELEASE}","events":[],"x":"${'a'.repeat(9000)}"}`);
    expect(big.status).toBe(413);
    expect(await statements().countDocuments()).toBe(0);
    const ok = await send(Array.from({ length: 20 }, () => dwell()));
    expect(ok.status).toBe(202);
    expect(ok.text).toBe('');
    expect(await statements().countDocuments()).toBe(20);
  });

  it('AN-042: a batch of 20 events with the longest ids stays under 8 kB (the collector never hits 413)', () => {
    const id64 = 'x'.repeat(64);
    const body = JSON.stringify({
      release: '2026.12.03-abcdef0-dirty.123456',
      events: Array.from({ length: 20 }, () =>
        pick({
          modelId: id64,
          textureId: id64,
          quizId: id64,
          context: 'quiz',
          uv: [0.123456789012345, 0.987654321098765],
        }),
      ),
    });
    expect(Buffer.byteLength(body)).toBeLessThan(8 * 1024);
  });
});

describe('AN-043: limits per user and per process (429 with Retry-After)', () => {
  it('AN-043: the 121st event of bart in a minute → 429 REQUEST_INVALID "Too many requests", Retry-After; erik still passes', async () => {
    for (let i = 0; i < 6; i++) expect((await send(Array.from({ length: 20 }, () => dwell()))).status).toBe(202);
    clock += 20_000;
    const over = await send([dwell()]);
    expect(over.status).toBe(429);
    expect(over.headers['retry-after']).toBe('40');
    expect(over.body).toMatchObject({ status: 429, title: 'Too many requests', code: 'REQUEST_INVALID' });
    expect(await statements().countDocuments()).toBe(120);
    expect((await send([dwell()], auth('erik-sub', ['student']))).status).toBe(202);
    clock += 40_000;
    expect((await send([dwell()])).status).toBe(202);
  });

  it('NIT-3: refusals log one counts-only warning per window, not one per batch', async () => {
    limits.perUser = 5;
    const warnings = () => log.lines().filter((l) => l['event.action'] === 'learning-rate-limited');
    const before = warnings().length;
    expect((await send(Array.from({ length: 5 }, () => dwell()))).status).toBe(202);
    for (let i = 0; i < 3; i++) expect((await send([dwell()])).status).toBe(429);
    expect((await send([dwell()], auth('erik-sub', ['student']))).status).toBe(202);
    expect(warnings().length - before).toBe(1);
    expect(warnings().at(-1)).toMatchObject({
      'log.level': 'warn',
      'event.dataset': 'mish.analytics',
      'mish.analytics.limit.perUser': 5,
      'mish.analytics.limit.perProcess': 6_000,
    });
    // Limits only (S9): what this line adds are the two limits; it never names the pseudonym, and the subject is only
    // the kit's `user.id` request context every line of a request carries.
    const line = warnings().at(-1)!;
    expect(Object.keys(line).filter((k) => k.startsWith('mish.'))).toEqual([
      'mish.analytics.limit.perUser',
      'mish.analytics.limit.perProcess',
    ]);
    expect(JSON.stringify(line).includes(learnerKey('bart-sub', KEY))).toBe(false);
    clock += 60_000;
    expect((await send(Array.from({ length: 5 }, () => dwell()))).status).toBe(202);
    expect((await send([dwell()])).status).toBe(429);
    expect(warnings().length - before).toBe(2);
  });

  it('AN-043: limits come before the schema: an invalid batch over the limit is 429, not 400', async () => {
    limits.perUser = 5;
    expect((await send(Array.from({ length: 5 }, () => dwell()))).status).toBe(202);
    expect((await send([{ kind: 'completed' }])).status).toBe(429);
  });

  it('AN-043: the process limit holds across users; a batch that does not fit is refused whole', async () => {
    limits.perProcess = 30;
    expect((await send(Array.from({ length: 20 }, () => dwell()))).status).toBe(202);
    expect(
      (
        await send(
          Array.from({ length: 11 }, () => dwell()),
          auth('erik-sub', ['student']),
        )
      ).status,
    ).toBe(429);
    expect(
      (
        await send(
          Array.from({ length: 10 }, () => dwell()),
          auth('erik-sub', ['student']),
        )
      ).status,
    ).toBe(202);
    expect(await statements().countDocuments()).toBe(30);
  });
});

describe('flag, roles and the objection', () => {
  it('AN-007 / R74: with analytics.collect off the route is 404 NOT_FOUND (after 401 for no token), nothing written', async () => {
    flags.collect = false;
    expect(
      (
        await http()
          .post('/api/learning-events')
          .send({ release: RELEASE, events: [dwell()] })
      ).status,
    ).toBe(401);
    const res = await send([dwell()]);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(await statements().countDocuments()).toBe(0);
  });

  it('AN-012: a teacher (alice) or an admin (carol) gets 202 and nothing is recorded', async () => {
    expect((await send([dwell()], auth('alice', ['student', 'teacher']))).status).toBe(202);
    expect((await send([dwell()], auth('carol', ['student', 'admin']))).status).toBe(202);
    expect(await statements().countDocuments()).toBe(0);
  });

  it('AN-050: bart with an objection gets 202 and nothing is written; after withdrawing it, records again', async () => {
    const k = learnerKey('bart-sub', KEY);
    await t.db.collection(PREFERENCES_COLLECTION).insertOne({ _id: k as never, objection: true, updated: new Date() });
    expect((await send([dwell(), view()])).status).toBe(202);
    expect(await statements().countDocuments()).toBe(0);
    await t.db.collection(PREFERENCES_COLLECTION).updateOne({ _id: k as never }, { $set: { objection: false } });
    expect((await send([dwell()])).status).toBe(202);
    expect(await statements().countDocuments()).toBe(1);
  });
});

describe('AN-044: objects the caller may not read are dropped and counted, the batch is still 202', () => {
  it('AN-044: draft chapter, subchapter outside the outline (or a level-2 heading), draft model, foreign texture', async () => {
    const res = await send([
      dwell({ chapterId: CH_DRAFT }),
      dwell({ subchapterId: 's-gone' }),
      dwell({ subchapterId: 'h2-a' }),
      dwell({ chapterId: 'ch-missing' }),
      view({ modelId: MODEL_DRAFT }),
      pick({ modelId: MODEL_DRAFT }),
      pick({ textureId: 'tex-other' }),
      dwell({ subchapterId: 's-2' }),
      view(),
      pick({ textureId: 'tex-main' }),
    ]);
    expect(res.status).toBe(202);
    const kept = await statements().find().toArray();
    expect(kept.map((s) => [s.v, s.o.t, s.o.id]).sort()).toEqual(
      [
        ['experienced', 'subchapter', 's-2'],
        ['interacted', 'model', MODEL],
        ['interacted', 'model-area', 'tex-main'],
      ].sort(),
    );
    const line = log
      .lines()
      .filter((l) => l['event.action'] === 'learning-ingest')
      .at(-1);
    expect(line).toMatchObject({
      'mish.analytics.received': 10,
      'mish.analytics.stored': 3,
      'mish.analytics.dropped': 7,
    });
  });

  it('AN-044: an area pick in a quiz only with a running attempt of the caller on that model and texture; without quizId dropped', async () => {
    const attempt = (userId: string, state: string) => ({
      _id: `a-${userId}-${state}`,
      userId,
      quizId: 'quiz-1',
      number: 1,
      state,
      startedAt: new Date(),
      deadline: null,
      // The attempt froze version 2 of the model (published is 3 now): the record names what the student saw.
      snapshot: {
        questions: [
          {
            questionId: 'q1',
            type: 'TEXTURE_CLICK',
            model: { modelId: MODEL, version: 2, textures: [{ textureId: 'tex-areas' }] },
          },
        ],
        maxScore: 1,
      },
      answers: {},
    });
    await t.db
      .collection('assessment_attempts')
      .insertMany([attempt('erik-sub', 'in-progress'), attempt('bart-sub', 'submitted')] as never[]);
    const q = (over: Record<string, unknown> = {}) => pick({ context: 'quiz', quizId: 'quiz-1', ...over });
    expect((await send([q(), q({ quizId: undefined })])).status).toBe(202);
    expect(await statements().countDocuments()).toBe(0);
    expect(
      (
        await send(
          // DEVCR-AN-7 MINOR-2: a texture the attempt's model does not have is junk, not a pick.
          [q(), q({ modelId: MODEL_DRAFT }), q({ quizId: 'quiz-2' }), q({ textureId: 'tex-junk' })],
          auth('erik-sub', ['student']),
        )
      ).status,
    ).toBe(202);
    const kept = await statements().find().toArray();
    expect(kept).toHaveLength(1);
    expect(kept[0]?.c).toMatchObject({ quizId: 'quiz-1', modelId: MODEL, modelVersion: 2, src: 'client' });
    expect(kept[0]?.r).toEqual({ uv: [0.5, 0.25] });
  });
});

describe('AN-045 and the stored shape (R71, AN-001, AN-002)', () => {
  it('AN-045: duration cut to 30 min, gestures to 10 000, UV to multiples of 1/256', async () => {
    await send([
      dwell({ durationMs: 3_600_000 }),
      view({ durationMs: 86_400_000, rot: 20_000, zoom: 1_000_000, tex: 7 }),
      pick({ uv: [0.1234, 0] }),
      pick({ uv: [0.9999, 1] }),
    ]);
    const byKind = Object.fromEntries(
      (await statements().find().toArray()).map((s) => [`${s.o.t}${s.r?.uv?.[0] ?? ''}`, s.r]),
    );
    expect(byKind['subchapter']).toEqual({ durationMs: 1_800_000 });
    expect(byKind['model']).toEqual({ durationMs: 1_800_000, rot: 10_000, zoom: 10_000, tex: 7 });
    expect(byKind['model-area0.125']).toEqual({ uv: [0.125, 0] });
    expect(byKind['model-area1']).toEqual({ uv: [1, 1] });
  });

  it('AN-047: with reading time switched off a dwell is not stored, the rest of the batch is', async () => {
    flags.readingTime = false;
    expect((await send([dwell(), view(), pick()])).status).toBe(202);
    expect((await statements().find().toArray()).map((s) => s.o.t).sort()).toEqual(['model', 'model-area']);
  });

  it('R71: the pseudonym of the token, server time, src client and the batch release; no sub, no client time, a UUID id', async () => {
    const before = Date.now();
    await send([dwell(), view(), pick()]);
    const all = await statements().find().toArray();
    expect(all).toHaveLength(3);
    for (const s of all) {
      expect(s.k).toBe(learnerKey('bart-sub', KEY));
      expect(s._id).toMatch(/^[0-9a-f-]{36}$/);
      expect(s.ts.getTime()).toBeGreaterThanOrEqual(before);
      expect(s.c.src).toBe('client');
      expect(s.c.rel).toBe(RELEASE);
      expect(JSON.stringify(s)).not.toContain('bart');
    }
    const of = (type: string): LearningStatement => all.find((s) => s.o.t === type)!;
    const [d, v, p] = [of('subchapter'), of('model'), of('model-area')];
    expect([d.v, d.o, d.c.chapterId]).toEqual(['experienced', { t: 'subchapter', id: 's-1', p: CH }, CH]);
    expect([v.v, v.o, v.c.modelId, v.c.modelVersion]).toEqual(['interacted', { t: 'model', id: MODEL }, MODEL, 3]);
    expect([p.v, p.o, p.c.modelId]).toEqual(['interacted', { t: 'model-area', id: 'tex-areas', p: MODEL }, MODEL]);
  });

  it('S9: the ingest log has counts only – no pseudonym, no subject, no ids of the events', async () => {
    const from = log.raw().length;
    await send([dwell(), pick()]);
    const raw = log.raw().slice(from);
    const line = log
      .lines()
      .filter((l) => l['event.action'] === 'learning-ingest')
      .at(-1);
    expect(line).toMatchObject({ 'mish.analytics.received': 2, 'mish.analytics.stored': 2 });
    for (const secret of [learnerKey('bart-sub', KEY), CH, 's-1', MODEL, 'tex-areas'])
      expect(raw.includes(secret), secret).toBe(false);
  });
});

describe('learning-event.ingest: every matrix cell over HTTP (generated)', () => {
  const cases = cellCases(matrix, 'ingestLearningEvents');
  it('covers every role of learning-event.ingest', () => {
    expect(new Set(cases.map((c) => c.role))).toEqual(new Set(['student', 'teacher', 'admin']));
  });
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const roles = c.role === 'student' ? ['student'] : ['student', c.role];
    const res = await send([dwell()], auth(`${c.role}-sub`, roles));
    expect(res.status).toBe(c.expected.allowed ? 202 : (c.expected as { status: number }).status);
  });
});
