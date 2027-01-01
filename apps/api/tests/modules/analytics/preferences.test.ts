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
import { defaultFlagValues, type FlagName } from '@mish/flags';
import type { ServerFlags } from '@mish/flags/server';
import {
  cellCases,
  JobQueue,
  JOBS_COLLECTION,
  learnerKey,
  loadConfig,
  loadMatrix,
  type LearningStatement,
} from '@mish/service-kit';
import { captureLogger, createTestIssuer, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { AppModule } from '../../../src/app.module';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { FEATURE_FLAGS } from '../../../src/modules/flags';
import { LearningPreferencesController } from '../../../src/modules/analytics/preferences.controller';
import { ROLLUP_JOB } from '../../../src/modules/analytics/rollup';
import {
  ANALYTICS_RAW_RETENTION_DAYS,
  PREFERENCES_COLLECTION,
  STATEMENTS_COLLECTION,
} from '../../../src/modules/analytics/statements';

// "Data o mém učení" and the objection (AN-8, ADR 0008 R74; AN-050…AN-052, AUD-010, S11) in the whole app: AppModule
// with the real matrix and guard, the real ingest (AN-7) and the real teacher aggregation (AN-5), over a Testcontainers
// replica set. The objection is raised over HTTP and its effect is read where it must act – the ingest and an
// aggregate – so a stored objection that nobody reads (or reads under another key) fails here.

const repoRoot = path.resolve(__dirname, '../../../../..');
const KEY = 'mish-test-learner-key-0000000000000000';
const RELEASE = '1.4.0';
const CH = 'ch-an8';
const matrix = loadMatrix();
const keyOf = (sub: string) => learnerKey(sub, KEY);

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const log = captureLogger();
let logMark = 0;
const flags = { collect: true, client: true };

/** Log records written since this test started. */
const logLines = () =>
  log
    .raw()
    .slice(logMark)
    .split('\n')
    .filter((l) => l !== '')
    .map((l) => JSON.parse(l) as Record<string, unknown>);
const audits = () =>
  logLines().filter((l) => l['event.dataset'] === 'mish.audit' && l['event.action'] === 'analytics.objection');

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
          : name === 'analytics.client'
            ? flags.client
            : defaultFlagValues()[name],
      webValues: () => ({}) as never,
      client: undefined as never,
    } satisfies ServerFlags)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
  const now = new Date();
  const h = (id: string, text: string) => ({ id, type: 'header', data: { text, level: 1 } });
  await t.db.collection('chapters').insertOne({
    _id: CH,
    name: 'Mozek',
    nameKey: 'mozek',
    description: null,
    content: { blocks: [h('s-1', 'Mozek'), h('s-2', 'Lebka')] },
    mainModelId: null,
    subchapterModels: [],
    modelIds: [],
    state: 'published',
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
  } as never);
});
afterAll(async () => {
  await app?.close();
  await t?.close();
});
beforeEach(async () => {
  flags.collect = true;
  flags.client = true;
  logMark = log.raw().length;
  for (const c of [STATEMENTS_COLLECTION, PREFERENCES_COLLECTION, JOBS_COLLECTION])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const as = async (sub: string, roles: string[] = ['student']) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const bart = () => as('bart-sub');
const data = async (who = bart(), query = '') =>
  http()
    .get(`/api/analytics/me/data${query}`)
    .set(await who);
const put = async (body: unknown, who = bart()) =>
  http()
    .put('/api/analytics/me/preferences')
    .set(await who)
    .send(body as object);
const statements = () => t.db.collection<LearningStatement>(STATEMENTS_COLLECTION);

// -------------------------------------------------------------------------------------------------- seeding
const NOW = Date.now() + 60_000; // at or after the real time: the TTL monitor never removes what a test counts
const at = (offsetMs: number) => new Date(NOW + offsetMs);
let seq = 0;
type Kind = Pick<LearningStatement, 'v' | 'o'> & { src: 'server' | 'client' };
const KINDS = {
  'chapter-opened': { v: 'experienced', o: { t: 'chapter', id: CH }, src: 'server' },
  'subchapter-completed': { v: 'completed', o: { t: 'subchapter', id: 's-1', p: CH }, src: 'server' },
  'quiz-attempted': { v: 'attempted', o: { t: 'quiz', id: 'qz1' }, src: 'server' },
  'quiz-completed': { v: 'completed', o: { t: 'quiz', id: 'qz1' }, src: 'server' },
  'subchapter-dwell': { v: 'experienced', o: { t: 'subchapter', id: 's-1', p: CH }, src: 'client' },
  'model-view': { v: 'interacted', o: { t: 'model', id: 'm1' }, src: 'client' },
  'area-select': { v: 'interacted', o: { t: 'model-area', id: 'tex', p: 'm1' }, src: 'client' },
} satisfies Record<string, Kind>;
async function record(sub: string, kind: keyof typeof KINDS, ts = at(0)): Promise<void> {
  const { v, o, src } = KINDS[kind] as Kind;
  await statements().insertOne({
    _id: `st-${++seq}`,
    k: keyOf(sub),
    v,
    o,
    c: { chapterId: CH, src, rel: 'test' },
    ts,
    stored: new Date(),
  });
}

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

// ---------------------------------------------------------------------------------------------------- AN-051
describe('AN-051: getMyLearningData – own records by category, oldest record, retention, objection and collection', () => {
  it('AN-051: bart with 3 chapter-opened records → that category counts 3; every category is listed, T1 then T2', async () => {
    for (const offset of [0, 1000, 2000]) await record('bart-sub', 'chapter-opened', at(offset));
    const res = await data();
    expect(res.status).toBe(200);
    expectShape('LearningData', res.body);
    expect(res.body.categories).toEqual([
      { category: 'chapter-opened', tier: 'T1', count: 3 },
      { category: 'subchapter-completed', tier: 'T1', count: 0 },
      { category: 'quiz-attempted', tier: 'T1', count: 0 },
      { category: 'quiz-completed', tier: 'T1', count: 0 },
      { category: 'subchapter-dwell', tier: 'T2', count: 0 },
      { category: 'model-view', tier: 'T2', count: 0 },
      { category: 'area-select', tier: 'T2', count: 0 },
    ]);
    expect(res.body.oldestRecord).toBe(at(0).toISOString());
    expect(res.body.retentionDays).toBe(ANALYTICS_RAW_RETENTION_DAYS);
    expect(res.body.objection).toEqual({ objection: false, since: null });
    expect(res.body.collection).toEqual({ collect: true, client: true, readingTime: true });
  });

  it('AN-051: each kind of record lands in its own category (verb and object type), the oldest of all is reported', async () => {
    const kinds = Object.keys(KINDS) as (keyof typeof KINDS)[];
    for (const [i, kind] of kinds.entries()) for (let n = 0; n <= i; n++) await record('bart-sub', kind, at(-i * 1000));
    const res = await data();
    expect(res.body.categories.map((c: { category: string; count: number }) => [c.category, c.count])).toEqual(
      kinds.map((kind, i) => [kind, i + 1]),
    );
    expect(res.body.oldestRecord).toBe(at(-(kinds.length - 1) * 1000).toISOString());
  });

  it("AN-051: only the caller's own records; a user id or a pseudonym in the query changes nothing", async () => {
    await record('bart-sub', 'chapter-opened');
    for (let n = 0; n < 4; n++) await record('erik-sub', 'model-view', at(-10_000));
    const own = await data();
    const spoof = await data(bart(), `?userId=erik-sub&sub=erik-sub&k=${keyOf('erik-sub')}`);
    expect(spoof.body).toEqual(own.body);
    expect(own.body.categories.find((c: { category: string }) => c.category === 'model-view').count).toBe(0);
    expect(own.body.oldestRecord).toBe(at(0).toISOString());
    const erik = (await data(as('erik-sub'))).body;
    expect(erik.categories.find((c: { category: string }) => c.category === 'model-view').count).toBe(4);
    expect(JSON.stringify(own.body)).not.toContain(keyOf('bart-sub'));
  });

  it('AN-051: without records the oldest is null and every count 0; the flags are reported as they are (off in production)', async () => {
    flags.collect = false;
    flags.client = false;
    const res = await data();
    expect(res.status).toBe(200);
    expect(res.body.oldestRecord).toBeNull();
    expect(res.body.categories.every((c: { count: number }) => c.count === 0)).toBe(true);
    expect(res.body.collection).toEqual({ collect: false, client: false, readingTime: true });
    flags.collect = true;
    expect((await data()).body.collection).toEqual({ collect: true, client: false, readingTime: true });
  });

  it('AN-051: anonymous is 401; the route is not behind analytics.collect (transparency also when nothing is collected)', async () => {
    expect((await http().get('/api/analytics/me/data')).status).toBe(401);
    flags.collect = false;
    expect((await data()).status).toBe(200);
    expect((await put({ objection: true })).status).toBe(200);
  });

  it('AN-051: the controller fails closed when the matrix would grant the operation under another condition', () => {
    const controller = new LearningPreferencesController({ data: async () => ({}) } as never);
    const principal = { sub: 'bart-sub', roles: new Set(['student' as const]) };
    expect(() => controller.data({ unrestricted: true, anyOf: [] } as never, principal)).toThrow(/only the condition/);
    expect(() => controller.data({ unrestricted: false, anyOf: [{ when: ['owner'] }] } as never, principal)).toThrow();
  });
});

// ---------------------------------------------------------------------------------------- AN-050, S11, AN-052
describe('AN-050 / S11: the objection raised over HTTP stops the ingest on the server', () => {
  const dwell = { kind: 'subchapter-dwell', chapterId: CH, subchapterId: 's-1', durationMs: 42_000 };
  const ingest = async () =>
    http()
      .post('/api/learning-events')
      .set(await bart())
      .send({ release: RELEASE, events: [dwell] });

  it('AN-050: bart objects → 200 with since; his next batch is 202 and nothing is written; withdrawn → recorded again', async () => {
    expect((await ingest()).status).toBe(202);
    expect(await statements().countDocuments()).toBe(1);

    const before = Date.now();
    const raised = await put({ objection: true });
    expect(raised.status).toBe(200);
    expectShape('LearningPreferences', raised.body);
    expect(raised.body.objection).toBe(true);
    expect(Date.parse(raised.body.since)).toBeGreaterThanOrEqual(before - 1000);
    expect((await data()).body.objection).toEqual(raised.body);

    // S11: the server checks it on every batch, whatever the client does
    for (let n = 0; n < 3; n++) expect((await ingest()).status).toBe(202);
    expect(await statements().countDocuments()).toBe(1);

    const withdrawn = await put({ objection: false });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body).toEqual({ objection: false, since: null });
    expect((await ingest()).status).toBe(202);
    expect(await statements().countDocuments()).toBe(2);
  });

  it("AN-050: the objection is stored under the caller's pseudonym only (never the sub), and only for the caller", async () => {
    await put({ objection: true });
    const docs = await t.db.collection(PREFERENCES_COLLECTION).find().toArray();
    expect(docs.map((d) => d._id)).toEqual([keyOf('bart-sub')]);
    expect(JSON.stringify(docs)).not.toContain('bart-sub');
    expect((await data(as('erik-sub'))).body.objection).toEqual({ objection: false, since: null });
  });

  it('AN-050: idempotent – a repeated objection keeps its first date; withdrawing removes the record (kept only while it stands)', async () => {
    const first = (await put({ objection: true })).body;
    await new Promise((resolve) => setTimeout(resolve, 20));
    const again = (await put({ objection: true })).body;
    expect(again).toEqual(first);
    expect((await data()).body.objection).toEqual(first);
    await put({ objection: false });
    expect(await t.db.collection(PREFERENCES_COLLECTION).countDocuments()).toBe(0);
    expect((await put({ objection: false })).body).toEqual({ objection: false, since: null });
  });

  it('AN-050: an invalid body is 400 and changes nothing (closed schema: no other field, no learner)', async () => {
    for (const body of [
      {},
      { objection: 'yes' },
      { objection: 1 },
      { objection: true, learnerKey: keyOf('erik-sub') },
      { objection: true, userId: 'erik-sub' },
    ]) {
      const res = await put(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(await t.db.collection(PREFERENCES_COLLECTION).countDocuments()).toBe(0);
    expect((await http().put('/api/analytics/me/preferences').send({ objection: true })).status).toBe(401);
    expect(audits().filter((a) => a['event.outcome'] === 'success')).toEqual([]);
  });
});

describe('AN-052: the objection raised over HTTP leaves the whole student out of the aggregates', () => {
  it('AN-052: a raised objection enqueues a rollup run (closed months are computed again on the worker, not in the request)', async () => {
    const jobs = () => t.db.collection(JOBS_COLLECTION).find({ kind: ROLLUP_JOB }).toArray();
    await put({ objection: true });
    // the daily run's key (QueueWorker.every): one queued or running rollup job at a time, cluster-wide
    expect((await jobs()).map((j) => [j['state'], j['dedupeKey']])).toEqual([['queued', 'recurring:analytics-rollup']]);
    expect(JSON.stringify(await jobs())).not.toContain(keyOf('bart-sub'));
    // a repeated objection or a withdrawal changes nothing in the rollups: no further run
    await t.db.collection(JOBS_COLLECTION).deleteMany({});
    await put({ objection: true });
    await put({ objection: false });
    expect(await jobs()).toEqual([]);
  });

  it('AN-052: with the daily rollup run already queued, an objection adds no second run (shared dedupe key)', async () => {
    await app.get(JobQueue).enqueue({ kind: ROLLUP_JOB, payload: {}, dedupeKey: 'recurring:analytics-rollup' });
    const res = await put({ objection: true });
    expect(res.status).toBe(200);
    expect(await t.db.collection(JOBS_COLLECTION).countDocuments({ kind: ROLLUP_JOB })).toBe(1);
  });

  it('AN-052: a failing enqueue does not fail the objection: 200, stored, a warning without the pseudonym', async () => {
    const spy = vi.spyOn(app.get(JobQueue), 'enqueue').mockRejectedValueOnce(new Error('queue down'));
    try {
      const res = await put({ objection: true });
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ objection: true });
    } finally {
      spy.mockRestore();
    }
    expect(await t.db.collection(PREFERENCES_COLLECTION).findOne({ _id: keyOf('bart-sub') as never })).toMatchObject({
      objection: true,
    });
    const warnings = logLines().filter((l) => l['event.action'] === 'rollup-enqueue-failed');
    expect(warnings).toHaveLength(1);
    // the request context names the user (user.id, as on every request line); the pseudonym never sits beside it
    expect(log.raw().slice(logMark)).not.toContain(keyOf('bart-sub'));
  });

  const reach = async () =>
    http()
      .get(`/api/analytics/chapters/${CH}/reach`)
      .set(await as('alice', ['student', 'teacher']));

  it('AN-052: 5 students opened the chapter; bart objects → the reach is not sufficient (his older records too); withdrawn → back', async () => {
    for (const sub of ['bart-sub', 'p1', 'p2', 'p3', 'p4']) await record(sub, 'chapter-opened', at(-60_000));
    expect((await reach()).body).toMatchObject({ learnerCount: 5, sufficient: true });
    await put({ objection: true });
    expect((await reach()).body).toEqual({
      chapterId: CH,
      learnerCount: null,
      sufficient: false,
      subchapters: [],
      readingTimeMeasured: true,
    });
    await put({ objection: false });
    expect((await reach()).body).toMatchObject({ learnerCount: 5, sufficient: true });
  });
});

// ---------------------------------------------------------------------------------------------------- AUD-010
describe('AUD-010: a changed objection is audited with the user id and the new state, never the pseudonym', () => {
  it('AUD-010: raise → {analytics.objection, success, user.id, true}; withdraw → false; nothing personal beyond user.id', async () => {
    await put({ objection: true });
    await put({ objection: false });
    expect(
      audits().map((a) => [a['event.outcome'], a['user.id'], a['mish.analytics.objection'], a['mish.entity.type']]),
    ).toEqual([
      ['success', 'bart-sub', true, 'learning-preferences'],
      ['success', 'bart-sub', false, 'learning-preferences'],
    ]);
    for (const a of audits()) expect(a['mish.entity.id']).toBeUndefined();
    // S9 / AUD-010: the pseudonym appears in no log line of these requests
    expect(log.raw().slice(logMark)).not.toContain(keyOf('bart-sub'));
  });

  it('AUD-004: a request that changed nothing is not audited (repeated objection, withdrawing none)', async () => {
    await put({ objection: false });
    await put({ objection: true });
    await put({ objection: true });
    expect(audits().map((a) => a['mish.analytics.objection'])).toEqual([true]);
  });

  it('AUD-010: reading the own data is not audited (no write)', async () => {
    await data();
    expect(logLines().filter((l) => l['event.dataset'] === 'mish.audit')).toEqual([]);
  });
});

// ------------------------------------------------------------------------------------------------ matrix cells
describe('analytics.read-own and analytics.preferences-own: every matrix cell over HTTP (generated)', () => {
  const readCases = cellCases(matrix, 'getMyLearningData');
  const writeCases = cellCases(matrix, 'updateMyLearningPreferences');
  it('covers every role of both actions', () => {
    expect(new Set(readCases.map((c) => c.role))).toEqual(new Set(['student', 'teacher', 'admin']));
    expect(new Set(writeCases.map((c) => c.role))).toEqual(new Set(['student', 'teacher', 'admin']));
  });
  // `self` holds by construction: neither route names a user, so the case that belongs to somebody else can only be
  // checked as "the other user's records/preferences are not the ones read or written".
  it.each(readCases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const roles = c.role === 'student' ? ['student'] : ['student', c.role];
    const sub = `${c.role}-sub`;
    await record(c.resource(sub).userId ?? 'someone-else', 'quiz-attempted');
    const res = await data(as(sub, roles));
    expect(res.status).toBe(200);
    expect(res.body.categories.find((x: { category: string }) => x.category === 'quiz-attempted').count).toBe(
      c.expected.allowed ? 1 : 0,
    );
  });
  it.each(writeCases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const roles = c.role === 'student' ? ['student'] : ['student', c.role];
    const sub = `${c.role}-sub`;
    const owner = c.resource(sub).userId ?? 'someone-else';
    const res = await put({ objection: true }, as(sub, roles));
    expect(res.status).toBe(200);
    const stored = await t.db.collection(PREFERENCES_COLLECTION).countDocuments({ _id: keyOf(owner) as never });
    expect(stored).toBe(c.expected.allowed ? 1 : 0);
  });
});
