import 'reflect-metadata';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { ObjectId, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import { repeatAfterLostCommit } from '../../../lost-commit';
import {
  CleanupRegistry,
  JOBS_COLLECTION,
  loadMatrix,
  ServiceKitModule,
  type LearningStatement,
  KIT_MONGO,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { failFinalWrite } from '../../../shared/final-write';
import { holdChunkInsert } from '../../../shared/gridfs-hold.fixture';
import { OperationsModule, OperationsService } from '../../../../src/modules/operations';
import { PREFERENCES_COLLECTION, STATEMENTS_COLLECTION } from '../../../../src/modules/analytics/statements';
import { EXPORT_CLEANUP, exportCleanupTask } from '../../../../src/modules/analytics/export/cleanup';
import { LearningExportService } from '../../../../src/modules/analytics/export/export.service';
import { LearningExportModule } from '../../../../src/modules/analytics/export/export.module';
import { EXPORTS_BUCKET, exportsBucket } from '../../../../src/modules/analytics/export/export-store';
import { xapiStatementSchema, type XapiStatement } from '../../../../src/modules/analytics/export/xapi-schema';
import { leaveDownload, stalledDownload } from '../../../shared/download.fixture';

// AN-9 (ADR 0008 R80; AN-060…AN-063, AUD-010, S1, S10): the research export end to end on a Testcontainers replica set –
// real guard and matrix, real operations module and queue worker, real migrations (the cursor uses the `ts` index),
// GridFS. Seeded `analytics_statements` stand in for the producers (AN-3, AN-7).

// The export key never leaves the job's memory, so the test cannot read it from anywhere – which is the point. To prove
// that it is stored nowhere (DEVCR-AN-9 MAJOR-3) the mapper factory is wrapped: it records every key a run uses (the
// one the service passes, or the random one it would get) and what the mapper produced, then maps with the real code.
// The default random key of xapi.ts itself is guarded by xapi.test.ts (two mappers without a key share nothing).
const runs = vi.hoisted(() => ({
  keys: [] as Buffer[],
  firstNames: [] as (string | undefined)[],
  bytes: [] as number[],
}));
vi.mock('../../../../src/modules/analytics/export/xapi', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../../src/modules/analytics/export/xapi')>();
  const { randomBytes } = await import('node:crypto');
  return {
    ...real,
    createXapiMapper: (origin: string, key?: Buffer) => {
      const k = key ?? randomBytes(32);
      const run = runs.keys.push(k) - 1;
      runs.bytes[run] = 0;
      const mapper = real.createXapiMapper(origin, k);
      return {
        map: (statement: LearningStatement) => {
          const out = mapper.map(statement);
          runs.firstNames[run] ??= out[0]?.actor.account.name;
          runs.bytes[run]! += out.reduce((n, x) => n + JSON.stringify(x).length + 1, 0);
          return out;
        },
      };
    },
  };
});
// The objection list (AN-052) is the real one; a test makes it fail to prove the export fails closed.
// `passes` = how many more reads succeed before every read fails (null = never fails).
const objectionList = vi.hoisted(() => ({ passes: null as number | null }));
vi.mock('../../../../src/modules/analytics/exclusions', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../../src/modules/analytics/exclusions')>();
  return {
    ...real,
    objectors: async (...args: Parameters<typeof real.objectors>) => {
      if (objectionList.passes !== null && objectionList.passes-- <= 0) throw new Error('preferences unavailable');
      return real.objectors(...args);
    },
  };
});

const repoRoot = path.resolve(__dirname, '../../../../../..');
const ORIGIN = 'https://mish.example.cz';
const log = captureLogger();

let t: TestDatabase;
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createTestIssuer>>;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({
          MONGO_URL: t.url,
          QUEUE_POLL_MS: '20',
          OUTBOX_POLL_MS: '20',
          ANALYTICS_EXPORT_ORIGIN: ORIGIN,
          // The cleanup runs only when a test calls it (with its own clock).
          CLEANUP_INTERVAL_S: String(7 * 24 * 3600),
        }),
        matrix: loadMatrix(),
        keys: issuer.keys,
        logger: log.logger,
      }),
      OperationsModule,
      LearningExportModule,
    ],
  }).compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.listen(0, '127.0.0.1');
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await app?.close();
  await t?.close();
});

beforeEach(async () => {
  await t.db.collection(STATEMENTS_COLLECTION).deleteMany({});
  await t.db.collection(PREFERENCES_COLLECTION).deleteMany({});
  await t.db.collection('operations').deleteMany({});
  await t.db.collection(`${EXPORTS_BUCKET}.files`).deleteMany({});
  await t.db.collection(`${EXPORTS_BUCKET}.chunks`).deleteMany({});
});

const http = () => request(app.getHttpServer());
const as = async (sub: string, roles: string[]) => ({ Authorization: `Bearer ${await issuer.token({ sub, roles })}` });
const carol = () => as('carol', ['student', 'admin']);
const admin2 = () => as('admin-2', ['student', 'admin']);
const alice = () => as('alice', ['student', 'teacher']);
const bart = () => as('bart', ['student']);

// ------------------------------------------------------------------------------------------------------ seeding
const KEYS = ['learner-01-aaaaaaaaaaa', 'learner-02-aaaaaaaaaaa', 'learner-03-aaaaaaaaaaa'];
// October 2026, inside an hour: the export must round it down (R80, DEVCR-AN-9 MAJOR-1).
const IN = (day: number) => new Date(Date.UTC(2026, 9, day, 10, 37, 12, 345));
const PERIOD = { from: '2026-10-01T00:00:00Z', to: '2026-11-01T00:00:00Z' };
const ctx = (extra: Partial<LearningStatement['c']> = {}) => ({ src: 'server' as const, rel: 'test', ...extra });
let seq = 0;
async function seed(docs: Omit<LearningStatement, '_id' | 'stored'>[]): Promise<string[]> {
  const withIds = docs.map((d) => ({ ...d, _id: `st-${++seq}`, stored: new Date() }));
  await t.db.collection<LearningStatement>(STATEMENTS_COLLECTION).insertMany(withIds);
  return withIds.map((d) => d._id);
}
const quizCompleted = (k: string, quizId: string, ts: Date, chapterId?: string) => ({
  k,
  v: 'completed' as const,
  o: { t: 'quiz' as const, id: quizId },
  r: {
    completion: 'submitted' as const,
    score: 0.5,
    durationMs: 60_432, // not whole seconds: the export rounds it (R80)
    q: [
      { id: 'q1', o: 'correct' as const, resp: ['a'], key: ['a'], lastMs: 12_345 },
      { id: 'q2', o: 'incorrect' as const, resp: ['b'], key: ['c'] },
    ],
  },
  c: ctx({ quizId, ...(chapterId === undefined ? {} : { chapterId }), attempt: 1 }),
  ts,
});
const chapterOpened = (k: string, chapterId: string, ts: Date) => ({
  k,
  v: 'experienced' as const,
  o: { t: 'chapter' as const, id: chapterId },
  c: ctx({ chapterId }),
  ts,
});
/** In October: 3 learners, quiz qz1 of chapter ch1 (2 completions = 2 × 3 statements), chapter openings, quiz qz2. */
async function seedOctober(): Promise<void> {
  await seed([
    quizCompleted(KEYS[0]!, 'qz1', IN(2), 'ch1'),
    quizCompleted(KEYS[1]!, 'qz1', IN(3), 'ch1'),
    chapterOpened(KEYS[0]!, 'ch1', IN(1)),
    chapterOpened(KEYS[2]!, 'ch2', IN(4)),
    quizCompleted(KEYS[2]!, 'qz2', IN(5)),
    // Outside the period: never exported.
    chapterOpened(KEYS[0]!, 'ch1', new Date('2026-09-30T23:59:59Z')),
    chapterOpened(KEYS[1]!, 'ch1', new Date('2026-11-01T00:00:00Z')),
  ]);
}

/** `n` quiz completions in October (about 2 kB of xAPI each), so a run writes several 255 kB GridFS chunks. */
async function seedMany(n: number): Promise<void> {
  const start = Date.UTC(2026, 9, 1, 8);
  await seed(
    Array.from({ length: n }, (_, i) => quizCompleted(KEYS[i % 3]!, 'qz1', new Date(start + i * 60_000), 'ch1')),
  );
}
const fileCounts = async () => [
  await t.db.collection(`${EXPORTS_BUCKET}.files`).countDocuments(),
  await t.db.collection(`${EXPORTS_BUCKET}.chunks`).countDocuments(),
];
/** Every encoding a key could be stored in. */
const encodings = (key: Buffer) => [key.toString('hex'), key.toString('base64'), key.toString('base64url')];
/** Everything a key could have been written to: operations, queue jobs, file documents, the outbox, the logs. */
async function everythingStored(): Promise<string> {
  const parts: unknown[] = [];
  for (const c of ['operations', JOBS_COLLECTION, `${EXPORTS_BUCKET}.files`, 'kit_outbox'])
    parts.push(await t.db.collection(c).find().toArray());
  return JSON.stringify(parts) + log.raw();
}

// ------------------------------------------------------------------------------------------------------ helpers
type OperationBody = {
  id: string;
  kind: string;
  state: string;
  result: { statementCount: number; expiresAt: string } | null;
  resource: { type: string; id: string; location?: string } | null;
  progress: { percent: number | null; step?: string } | null;
};
let idem = 0;
async function startExport(body: Record<string, unknown> = PERIOD, who = carol) {
  return http()
    .post('/api/analytics/exports')
    .set(await who())
    .set('Idempotency-Key', `export-key-${++idem}`)
    .send(body);
}
const operations = () => app.get(OperationsService);
async function finished(id: string): Promise<string> {
  await expect
    .poll(async () => (await operations().get(id))?.state, { timeout: ciMs(15_000), interval: 50 })
    .toMatch(/^(succeeded|failed|cancelled)$/);
  return (await operations().get(id))!.state;
}
async function exportOf(body: Record<string, unknown> = PERIOD) {
  const started = await startExport(body);
  expect(started.status, JSON.stringify(started.body)).toBe(202);
  const id = (started.body as OperationBody).id;
  expect(await finished(id)).toBe('succeeded');
  const op = await http()
    .get(`/api/operations/${id}`)
    .set(await carol());
  const file = await http()
    .get(`/api/analytics/exports/${id}/file`)
    .set(await carol())
    .buffer(true)
    .parse((res, cb) => {
      let data = '';
      res.on('data', (c: Buffer) => (data += c.toString('utf8')));
      res.on('end', () => cb(null, data));
    });
  expect(file.status, String(file.body)).toBe(200);
  const lines = (file.body as string).split('\n').filter((l) => l.length > 0);
  return {
    id,
    op: op.body as OperationBody,
    file,
    lines,
    statements: lines.map((l) => JSON.parse(l) as XapiStatement),
  };
}

// ------------------------------------------------------------------------------------------------ contract (ajv)
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
ajv.addSchema({
  $id: 'https://mish.test/api/common.yaml',
  ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api/common.yaml'), 'utf8')),
});
const operationSchema = ajv.getSchema('https://mish.test/api/common.yaml#/components/schemas/Operation')!;

// ---------------------------------------------------------------------------------------------------- AN-060
describe('startLearningExport with Idempotency-Key (#737)', () => {
  it('an export whose commit is not answered is not started a second time', async () => {
    const stored = () => t.db.collection<{ _id: string }>('operations').find().toArray();
    const made = await repeatAfterLostCommit(
      app.get<MongoClient>(KIT_MONGO),
      async () => (await stored()).length > 0,
      async () =>
        http()
          .post('/api/analytics/exports')
          .set(await carol())
          .set('Idempotency-Key', 'lost-commit-export')
          .send(PERIOD),
    );
    expect((await stored()).map((o) => o._id)).toEqual([made]);
  });
});

describe('startLearningExport', () => {
  it('AN-060: only the admin starts an export; teacher and student 403 ROLE_REQUIRED, without a token 401', async () => {
    for (const who of [alice, bart]) {
      const res = await startExport(PERIOD, who);
      expect([res.status, res.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    }
    expect((await http().post('/api/analytics/exports').send(PERIOD)).status).toBe(401);
    expect(await t.db.collection('operations').countDocuments()).toBe(0);
    const res = await startExport();
    expect(res.status).toBe(202);
    expect(res.headers['location']).toBe(`/api/operations/${res.body.id}`);
    expect(res.body).toMatchObject({ kind: 'analytics-export', initiatorId: 'carol' });
    expect(operationSchema(res.body), JSON.stringify(operationSchema.errors)).toBe(true);
  });

  it('the period is at most 13 months, from < to, one filter at most (422); a wrong shape is 400', async () => {
    const invalid = async (body: Record<string, unknown>) => {
      const res = await startExport(body);
      return [res.status, res.body.code, res.body.errors?.[0]?.code];
    };
    expect(await invalid({ from: PERIOD.to, to: PERIOD.from })).toEqual([422, 'VALIDATION_FAILED', 'PERIOD_EMPTY']);
    expect(await invalid({ from: PERIOD.from, to: PERIOD.from })).toEqual([422, 'VALIDATION_FAILED', 'PERIOD_EMPTY']);
    expect(await invalid({ from: '2026-01-01T00:00:00Z', to: '2027-02-01T00:00:01Z' })).toEqual([
      422,
      'VALIDATION_FAILED',
      'PERIOD_TOO_LONG',
    ]);
    expect(await invalid({ ...PERIOD, quizId: 'qz1', chapterId: 'ch1' })).toEqual([
      422,
      'VALIDATION_FAILED',
      'ONE_FILTER_ONLY',
    ]);
    expect((await invalid({ from: PERIOD.from }))[0]).toBe(400);
    expect((await invalid({ ...PERIOD, userId: 'bart' }))[0]).toBe(400);
    expect((await invalid({ from: '2026-10-01', to: '2026-11-01' }))[0]).toBe(400);
    expect(await t.db.collection('operations').countDocuments()).toBe(0);
    // Exactly 13 months is allowed.
    expect((await startExport({ from: '2026-01-01T00:00:00Z', to: '2027-02-01T00:00:00Z' })).status).toBe(202);
  });

  it('AUD-010: the start is audited with initiator, period, filter and record count – no pseudonym, no content', async () => {
    await seedOctober();
    const mark = log.lines().length;
    const res = await startExport({ ...PERIOD, quizId: 'qz1' });
    expect(res.status).toBe(202);
    const audits = log
      .lines()
      .slice(mark)
      .filter((l) => l['event.dataset'] === 'mish.audit');
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      'event.action': 'analytics.export',
      'event.outcome': 'success',
      'user.id': 'carol',
      'mish.entity.type': 'learning-export',
      'mish.entity.id': res.body.id,
      'mish.scope.from': '2026-10-01T00:00:00.000Z',
      'mish.scope.to': '2026-11-01T00:00:00.000Z',
      'mish.scope.filter.type': 'quiz',
      'mish.scope.filter.id': 'qz1',
      'mish.scope.count': 2,
    });
    await finished(res.body.id);
    const all = JSON.stringify(log.lines());
    for (const k of KEYS) expect(all).not.toContain(k);
  });
});

// ------------------------------------------------------------------------------------------------- the file
describe('the export file (NDJSON xAPI 1.0.3)', () => {
  it('AN-062: every line is a valid xAPI statement; the period is [from, to); a quiz completion is split per question', async () => {
    await seedOctober();
    const { op, file, lines, statements } = await exportOf();
    // 3 quiz completions × (1 + 2) + 2 chapter openings in October.
    expect(lines).toHaveLength(11);
    expect(op.result?.statementCount).toBe(11);
    // A finished export reports completion, not the last estimate of the loop (it stayed at 95 % before, AN-10 review),
    // and no stale step: the operations kit sets this on every succeeded operation (#318).
    expect(op.progress).toEqual({ percent: 100 });
    expect(op.resource).toMatchObject({ type: 'learning-export', location: `/api/analytics/exports/${op.id}/file` });
    expect(operationSchema(op), JSON.stringify(operationSchema.errors)).toBe(true);
    expect(Date.parse(op.result!.expiresAt) - Date.now()).toBeGreaterThan(23 * 3600_000);
    expect(file.headers['content-type']).toMatch(/^application\/x-ndjson/);
    expect(file.headers['cache-control']).toBe('no-store');
    expect(file.headers['content-disposition']).toMatch(/^attachment; filename="mish-xapi-\d{4}-\d{2}-\d{2}\.ndjson"$/);
    for (const s of statements) expect(xapiStatementSchema.parse(s)).toEqual(s);
    const verbs = statements.map((s) => s.verb.id.split('/').pop());
    expect(verbs.filter((v) => v === 'completed')).toHaveLength(3);
    expect(verbs.filter((v) => v === 'answered')).toHaveLength(6);
    expect(verbs.filter((v) => v === 'experienced')).toHaveLength(2);
    const completedIds = new Set(statements.filter((s) => s.verb.id.endsWith('/completed')).map((s) => s.id));
    for (const a of statements.filter((s) => s.verb.id.endsWith('/answered')))
      expect(completedIds.has(a.context!.statement!.id)).toBe(true);
    // R80 (user's decision on DEVCR-AN-9 MAJOR-1/2): whole UTC hours, whole seconds, no attempt number, no answer key.
    for (const s of statements) {
      expect(s.timestamp).toMatch(/^2026-10-\d{2}T10:00:00\.000Z$/);
      if (s.result?.duration !== undefined) expect(s.result.duration).toMatch(/^PT\d+S$/);
      if (s.verb.id.endsWith('/completed')) expect(s.result?.duration).toBe('PT60S');
      const extensions = { ...s.context?.extensions, ...s.result?.extensions };
      for (const key of Object.keys(extensions)) expect(key).not.toMatch(/attempt|last-answer|-ms$/);
    }
    expect(lines.join('\n')).not.toContain('correctResponsesPattern');
    expect(lines.join('\n')).not.toContain(':37:12');
    // Sorted by time.
    const times = statements.map((s) => s.timestamp);
    expect([...times].sort()).toEqual(times);
    expect(statements.every((s) => s.object.id.startsWith(`${ORIGIN}/xapi/activities/`))).toBe(true);
  });

  it('AN-061 / S1: pseudonyms are re-keyed per export – none equals a DB k, two exports share no name and no id', async () => {
    await seedOctober();
    const before = runs.keys.length;
    const first = await exportOf();
    const second = await exportOf();
    const names = (x: XapiStatement[]) => new Set(x.map((s) => s.actor.account.name));
    const a = names(first.statements);
    const b = names(second.statements);
    // The same 3 learners are in both, under different names.
    expect(a.size).toBe(3);
    expect(b.size).toBe(3);
    for (const n of a) expect(b.has(n)).toBe(false);
    for (const k of KEYS) {
      expect(a.has(k)).toBe(false);
      expect(b.has(k)).toBe(false);
      expect(first.lines.join('\n')).not.toContain(k);
    }
    const ids = new Set(first.statements.map((s) => s.id));
    for (const s of second.statements) expect(ids.has(s.id)).toBe(false);
    for (const s of [...first.statements, ...second.statements])
      expect(Object.keys(s.actor.account)).toEqual(['homePage', 'name']);
    // The key is in nothing stored: the job's payload holds only the scope, the file's metadata only the operation.
    for (const id of [first.id, second.id]) {
      const job = await t.db.collection(JOBS_COLLECTION).findOne({ 'payload.operationId': id });
      expect(Object.keys((job?.['payload'] as { input: object }).input).sort()).toEqual(['from', 'to']);
      const op = await t.db.collection('operations').findOne({ _id: id as never });
      expect(Object.keys(op?.['result'] as object).sort()).toEqual(['expiresAt', 'statementCount']);
    }
    const files = await t.db.collection(`${EXPORTS_BUCKET}.files`).find().toArray();
    expect(files.map((f) => Object.keys(f['metadata'] as object))).toEqual([['operationId'], ['operationId']]);
    // Nothing of the learners or the export pseudonyms in the logs (S9).
    const logged = JSON.stringify(log.lines());
    for (const n of [...a, ...b, ...KEYS]) expect(logged).not.toContain(n);
    // The real keys of both runs (one each, different) are in nothing stored and in no log, in any encoding.
    const keys = runs.keys.slice(before);
    expect(keys).toHaveLength(2);
    expect(keys[0]!.equals(keys[1]!)).toBe(false);
    const stored = await everythingStored();
    for (const key of keys) for (const e of encodings(key)) expect(stored).not.toContain(e);
    // And the operation carries only what the contract has: no progress params, no extra field.
    for (const id of [first.id, second.id]) {
      const op = await t.db.collection('operations').findOne({ _id: id as never });
      expect((op?.['progress'] as { params?: unknown } | null)?.params).toBeUndefined();
      // `input` is the scope the job was started with, `checkedAt` its place in the periodic clean-up (#522).
      expect(Object.keys(op?.['input'] as object).sort()).toEqual(['from', 'to']);
      expect(Object.keys(op ?? {}).sort()).toEqual(
        [
          '_id',
          'cancelRequested',
          'checkedAt',
          'created',
          'error',
          'finished',
          'initiatorId',
          'input',
          'kind',
          'kindCancellable',
          'progress',
          'resource',
          'result',
          'seq',
          'state',
          'updated',
        ].sort(),
      );
    }
  });

  it('a quiz or chapter filter exports only that object’s records (by context)', async () => {
    await seedOctober();
    const quiz = await exportOf({ ...PERIOD, quizId: 'qz2' });
    expect(quiz.statements).toHaveLength(3);
    expect(quiz.statements.every((s) => s.object.id.includes('/quiz/qz2') || s.object.id.includes('/question/'))).toBe(
      true,
    );
    const chapter = await exportOf({ ...PERIOD, chapterId: 'ch1' });
    // ch1: one opening + two qz1 completions (quiz of the chapter) × 3.
    expect(chapter.statements).toHaveLength(7);
    const empty = await exportOf({ ...PERIOD, chapterId: 'ch-unknown' });
    expect(empty.lines).toEqual([]);
    expect(empty.op.result?.statementCount).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------ objection (AN-052)
describe('the objection applies to the export (AN-052, ADR 0008 R74)', () => {
  const OBJECTOR = 'learner-04-objector-aaa';
  /** The objector's T1 and T2 records on the same objects as the others: the exclusion is by learner, not by object. */
  async function seedObjector(): Promise<void> {
    await seed([
      quizCompleted(OBJECTOR, 'qz1', IN(6), 'ch1'),
      chapterOpened(OBJECTOR, 'ch1', IN(7)),
      {
        k: OBJECTOR,
        v: 'interacted' as const,
        o: { t: 'model' as const, id: 'm1' },
        r: { durationMs: 5000, rot: 3 },
        c: ctx({ modelId: 'm1', modelVersion: 1 }),
        ts: IN(8),
      },
    ]);
    await t.db
      .collection(PREFERENCES_COLLECTION)
      .insertOne({ _id: OBJECTOR as never, objection: true, updated: new Date() });
  }
  const pseudonymOf = (k: string, key: Buffer) =>
    createHmac('sha256', key).update(k).digest().subarray(0, 16).toString('base64url');

  it('none of an objector’s T1 or T2 rows is exported, the other learners’ rows are; the audit counts only exported records', async () => {
    await seedOctober();
    await seedObjector();
    const mark = log.lines().length;
    const before = runs.keys.length;
    const { statements, op } = await exportOf();
    // seedOctober: 3 completions × 3 statements + 2 openings = 11; the objector's 3 + 1 + 1 are gone.
    expect(statements).toHaveLength(11);
    expect(op.result?.statementCount).toBe(11);
    expect(new Set(statements.map((s) => s.actor.account.name)).size).toBe(3);
    const [key] = runs.keys.slice(before);
    const objectorName = pseudonymOf(OBJECTOR, key!);
    expect(new Set(statements.map((s) => s.actor.account.name))).toContain(pseudonymOf(KEYS[0]!, key!));
    expect(statements.some((s) => s.actor.account.name === objectorName)).toBe(false);
    expect(statements.some((s) => s.verb.id.endsWith('/interacted'))).toBe(false);
    // With a filter too (DEVCR mK): the objector's qz1 completion is not in the quiz export.
    const quizBefore = runs.keys.length;
    const quiz = await exportOf({ ...PERIOD, quizId: 'qz1' });
    const [quizKey] = runs.keys.slice(quizBefore);
    expect(quiz.statements).toHaveLength(6);
    expect(quiz.statements.some((s) => s.actor.account.name === pseudonymOf(OBJECTOR, quizKey!))).toBe(false);
    const audit = log
      .lines()
      .slice(mark)
      .find((l) => l['event.action'] === 'analytics.export');
    expect(audit?.['mish.scope.count']).toBe(5);
  });

  it('fails closed: when the objection list cannot be read the start answers 500, a run fails and leaves no file', async () => {
    await seedOctober();
    await seedObjector();
    try {
      // The start reads it for the audited count: no operation, no audit.
      objectionList.passes = 0;
      const refused = await startExport();
      expect(refused.status).toBe(500);
      expect(await t.db.collection('operations').countDocuments()).toBe(0);
      // The start reads it, every run of the job cannot.
      objectionList.passes = 1;
      const started = await startExport();
      expect(started.status).toBe(202);
      const id = started.body.id as string;
      const jobs = t.db.collection(JOBS_COLLECTION);
      await expect
        .poll(
          async () => {
            await jobs.updateMany(
              { 'payload.operationId': id, state: 'queued', attempts: { $gt: 0 } },
              { $set: { runAt: new Date() } },
            );
            return (await operations().get(id))?.state;
          },
          { timeout: ciMs(15_000), interval: 50 },
        )
        .toMatch(/^(succeeded|failed)$/);
      expect((await operations().get(id))?.state).toBe('failed');
      expect(await fileCounts()).toEqual([0, 0]);
    } finally {
      objectionList.passes = null;
    }
  });
});

// -------------------------------------------------------------------------------------- cancel, failure, retry
describe('cancel, failure and retry (OPS-004, DEVCR-AN-9 MAJOR-4)', () => {
  it('the kind runs one export at a time per process and can be cancelled', () => {
    const definitions: { kind: string; concurrency?: number; cancellable: boolean }[] = [];
    const fake = {
      registerKind: (kind: string, d: { concurrency?: number; cancellable: boolean }) =>
        definitions.push({ kind, ...d }),
    };
    new LearningExportService(null as never, null as never, null as never, fake as never).onModuleInit();
    expect(definitions).toHaveLength(1);
    expect(definitions[0]).toMatchObject({ kind: 'analytics-export', concurrency: 1, cancellable: true });
  });

  it('a cancel in the middle of a run (after several chunks) ends cancelled with no file and no chunk', async () => {
    await seedMany(1_300);
    // Hold the run at its first progress report after 1 000 statements until the cancel has reached it: the signal
    // the operations runner gives the job is captured where it is made, and the held step waits for it to abort.
    const signals: AbortSignal[] = [];
    const any = AbortSignal.any.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'any').mockImplementation((list) => {
      const signal = any(list);
      signals.push(signal);
      return signal;
    });
    const service = operations() as unknown as { progress: (...args: unknown[]) => Promise<void> };
    const progress = service.progress.bind(service);
    let reached!: () => void;
    const midRun = new Promise<void>((resolve) => (reached = resolve));
    vi.spyOn(service, 'progress').mockImplementation(async (...args: unknown[]) => {
      const [, percent, step] = args;
      if (step === undefined && typeof percent === 'number' && percent > 0) {
        reached();
        await expect.poll(() => signals.some((s) => s.aborted), { timeout: ciMs(10_000), interval: 10 }).toBe(true);
      }
      return progress(...args);
    });
    const before = runs.keys.length;
    const started = await startExport();
    expect(started.status).toBe(202);
    await midRun;
    expect(runs.bytes[before]).toBeGreaterThan(2 * 255 * 1024);
    expect(await t.db.collection(`${EXPORTS_BUCKET}.chunks`).countDocuments()).toBeGreaterThan(1);
    const cancel = await http()
      .post(`/api/operations/${started.body.id as string}/cancel`)
      .set(await carol());
    expect(cancel.status).toBe(202);
    expect(await finished(started.body.id as string)).toBe('cancelled');
    expect(await fileCounts()).toEqual([0, 0]);
  });

  it('#502: a cancel while a chunk insert is in flight leaves no chunk (the delete waits for the insert)', async () => {
    await seedMany(1_300);
    const signals: AbortSignal[] = [];
    const any = AbortSignal.any.bind(AbortSignal);
    vi.spyOn(AbortSignal, 'any').mockImplementation((list) => {
      const signal = any(list);
      signals.push(signal);
      return signal;
    });
    // The insert of chunk 1 is held until the run's delete has completed (the late chunk would then land after it), or,
    // when the run waits for the insert first, until a while after the cancel reached the run.
    const { held, landed } = holdChunkInsert(EXPORTS_BUCKET, {
      n: 1,
      release: async () => {
        await expect.poll(() => signals.some((s) => s.aborted), { timeout: ciMs(10_000), interval: 10 }).toBe(true);
        await sleep(ciMs(500));
      },
    });
    const started = await startExport();
    expect(started.status).toBe(202);
    await held;
    const cancel = await http()
      .post(`/api/operations/${started.body.id as string}/cancel`)
      .set(await carol());
    expect(cancel.status).toBe(202);
    expect(await finished(started.body.id as string)).toBe('cancelled');
    await landed;
    expect(await fileCounts()).toEqual([0, 0]);
  });

  it('a run that fails in every attempt ends failed with no file and no chunk; every attempt has its own key', async () => {
    await seedMany(400);
    // The last record in time has no context: the mapper throws on it, after ~800 kB (several chunks) were written.
    await t.db.collection(STATEMENTS_COLLECTION).insertOne({
      _id: 'st-broken',
      k: KEYS[0],
      v: 'experienced',
      o: { t: 'chapter', id: 'ch1' },
      ts: new Date('2026-10-31T23:00:00Z'),
      stored: new Date(),
    } as never);
    const before = runs.keys.length;
    const started = await startExport();
    expect(started.status).toBe(202);
    const id = started.body.id as string;
    const jobs = t.db.collection(JOBS_COLLECTION);
    // The queue backs off 5 s and 10 s between attempts: each retry is moved to now instead of waiting.
    await expect
      .poll(
        async () => {
          await jobs.updateMany(
            { 'payload.operationId': id, state: 'queued', attempts: { $gt: 0 } },
            { $set: { runAt: new Date() } },
          );
          return (await operations().get(id))?.state;
        },
        { timeout: ciMs(30_000), interval: 50 },
      )
      .toBe('failed');
    expect(await fileCounts()).toEqual([0, 0]);
    // Three attempts, three keys, three different names for the same first learner – a retry starts over.
    const keys = runs.keys.slice(before);
    expect(keys).toHaveLength(3);
    expect(new Set(keys.map((k) => k.toString('hex'))).size).toBe(3);
    expect(new Set(runs.firstNames.slice(before)).size).toBe(3);
    for (const bytes of runs.bytes.slice(before)) expect(bytes).toBeGreaterThan(2 * 255 * 1024);
  });
});

// ----------------------------------------------------------------------------------------------------- AN-063
describe('a repeated export job (#566)', () => {
  it('the final write fails once: succeeded, the download is the second run’s file, the cleanup removes the first', async () => {
    await seedOctober();
    failFinalWrite(operations());
    const { id, lines } = await exportOf();
    expect(lines.length).toBeGreaterThan(0);
    expect(await t.db.collection(`${EXPORTS_BUCKET}.files`).countDocuments()).toBe(2);
    const later = () => new Date(Date.now() + 2 * 3600_000);
    await exportCleanupTask(operations(), later).run({ db: t.db, signal: new AbortController().signal });
    const left = await t.db.collection(`${EXPORTS_BUCKET}.files`).find().toArray();
    expect(left.map((f) => String(f._id))).toEqual([(await operations().get(id))!.resource!.id]);
  }, 30_000); // the retry waits for the queue's backoff (5 s)
});

describe('downloadLearningExport', () => {
  it('a client gone in the middle of a download: the source is closed', async () => {
    await seedOctober();
    const { id } = await exportOf();
    const source = stalledDownload();
    await leaveDownload(app, `/api/analytics/exports/${id}/file`, await carol(), source);
  });

  it('AN-063 / S10: only the initiator downloads; another admin 403 NOT_PERMITTED, teacher and student 403 ROLE_REQUIRED', async () => {
    await seedOctober();
    const { id } = await exportOf();
    const get = async (who: () => Promise<Record<string, string>>, opId = id) =>
      http()
        .get(`/api/analytics/exports/${opId}/file`)
        .set(await who());
    const other = await get(admin2);
    expect([other.status, other.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect(String(other.text)).not.toContain('actor');
    for (const who of [alice, bart]) {
      const res = await get(who);
      expect([res.status, res.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    }
    expect((await http().get(`/api/analytics/exports/${id}/file`)).status).toBe(401);
    expect((await get(carol, 'no-such-operation')).status).toBe(404);
    expect((await get(carol, 'bad id!')).status).toBe(400);
    // The denial is audited (the guard), the success is not (AUD-009).
    const denied = log
      .lines()
      .filter(
        (l) => l['event.dataset'] === 'mish.audit' && l['event.action'] === 'download' && l['user.id'] === 'admin-2',
      );
    expect(denied[0]).toMatchObject({ 'event.outcome': 'denied', 'mish.entity.id': id });
    expect(String(denied[0]?.['mish.reason'])).toMatch(/^NOT_PERMITTED/);
  });

  it('only an analytics-export operation, only after succeeded and only for 24 h (then 404)', async () => {
    const now = new Date();
    const doc = (over: Record<string, unknown>) => ({
      _id: `op-${++seq}`,
      kind: 'analytics-export',
      state: 'running',
      progress: null,
      resource: null,
      error: null,
      kindCancellable: true,
      cancelRequested: false,
      initiatorId: 'carol',
      created: now,
      updated: null,
      finished: null,
      seq: 1,
      ...over,
    });
    const ops = t.db.collection<{ _id: string } & Record<string, unknown>>('operations');
    const running = doc({});
    const otherKind = doc({ kind: 'search-reindex', state: 'succeeded' });
    await ops.insertMany([running, otherKind]);
    for (const op of [running, otherKind])
      expect(
        (
          await http()
            .get(`/api/analytics/exports/${op._id as string}/file`)
            .set(await carol())
        ).status,
      ).toBe(404);

    await seedOctober();
    const { id } = await exportOf();
    const download = async () =>
      (
        await http()
          .get(`/api/analytics/exports/${id}/file`)
          .set(await carol())
      ).status;
    // A finished operation of another kind with the same shape is not an export: the route does not know it.
    await ops.updateOne({ _id: id }, { $set: { kind: 'search-reindex' } });
    expect(await download()).toBe(404);
    await ops.updateOne({ _id: id }, { $set: { kind: 'analytics-export' } });
    expect(await download()).toBe(200);
    await ops.updateOne({ _id: id }, { $set: { 'result.expiresAt': new Date(Date.now() - 1000).toISOString() } });
    expect(
      (
        await http()
          .get(`/api/analytics/exports/${id}/file`)
          .set(await carol())
      ).status,
    ).toBe(404);
  });
});

// ----------------------------------------------------------------------------------------------------- cleanup
describe('cleanup of export files (AN-063, AS-06)', () => {
  it('is registered with the kit cleanup', () => {
    expect(app.get(CleanupRegistry).names).toContain(EXPORT_CLEANUP);
  });

  it('removes a file 24 h after it was written, keeps it until then; the download then answers 404', async () => {
    await seedOctober();
    const { id, op } = await exportOf();
    const file = await t.db.collection(`${EXPORTS_BUCKET}.files`).findOne({});
    const written = (file!['uploadDate'] as Date).getTime();
    const task = (at: number) => exportCleanupTask(operations(), () => new Date(at));
    const signal = new AbortController().signal;
    expect(await task(written + 24 * 3600_000 - 1000).run({ db: t.db, signal })).toBe(0);
    expect(await t.db.collection(`${EXPORTS_BUCKET}.files`).countDocuments()).toBe(1);
    expect(Date.parse(op.result!.expiresAt)).toBe(written + 24 * 3600_000);
    expect(await task(written + 24 * 3600_000).run({ db: t.db, signal })).toBe(1);
    expect(await t.db.collection(`${EXPORTS_BUCKET}.files`).countDocuments()).toBe(0);
    expect(await t.db.collection(`${EXPORTS_BUCKET}.chunks`).countDocuments()).toBe(0);
    // Even with an expiresAt not yet reached (clock skew), a removed file is a 404, never a broken stream.
    expect(
      (
        await http()
          .get(`/api/analytics/exports/${id}/file`)
          .set(await carol())
      ).status,
    ).toBe(404);
  });

  it('keeps the file of a queued or running operation, even when it is older than the in-flight hour', async () => {
    const ops = t.db.collection<{ _id: string } & Record<string, unknown>>('operations');
    const now = new Date();
    for (const [id, state] of [
      ['op-running', 'running'],
      ['op-queued', 'queued'],
    ] as const)
      await ops.insertOne({
        _id: id,
        kind: 'analytics-export',
        state,
        progress: null,
        resource: null,
        error: null,
        kindCancellable: true,
        cancelRequested: false,
        initiatorId: 'carol',
        created: now,
        updated: null,
        finished: null,
        seq: 1,
      });
    const bucket = exportsBucket(t.db);
    for (const operationId of ['op-running', 'op-queued'])
      await new Promise<void>((resolve, reject) =>
        bucket
          .openUploadStreamWithId(new ObjectId(), 'x.ndjson', { metadata: { operationId } })
          .on('finish', () => resolve())
          .on('error', reject)
          .end('{}\n'),
      );
    const signal = new AbortController().signal;
    const removed = await exportCleanupTask(operations(), () => new Date(Date.now() + 2 * 3600_000)).run({
      db: t.db,
      signal,
    });
    expect(removed).toBe(0);
    expect(await fileCounts()).toEqual([2, 2]);
  });

  it('removes leftovers: a file of a failed or vanished operation, an earlier attempt’s file, chunks without a file', async () => {
    await seedOctober();
    const { id } = await exportOf();
    const bucket = exportsBucket(t.db);
    const put = async (operationId: string) => {
      const fileId = new ObjectId();
      await new Promise<void>((resolve, reject) =>
        bucket
          .openUploadStreamWithId(fileId, 'x.ndjson', { metadata: { operationId } })
          .on('finish', () => resolve())
          .on('error', reject)
          .end('{}\n'),
      );
      return fileId;
    };
    await put(id); // an earlier attempt of the succeeded operation
    await put('vanished-op');
    // Chunks of a stream cut by a crash (no file document), two hours old.
    await t.db.collection(`${EXPORTS_BUCKET}.chunks`).insertOne({
      files_id: ObjectId.createFromTime(Math.floor(Date.now() / 1000) - 7200),
      n: 0,
      data: Buffer.from('x'),
    });
    const signal = new AbortController().signal;
    // Within the in-flight hour nothing is touched (a job may still be committing).
    expect(await exportCleanupTask(operations()).run({ db: t.db, signal })).toBe(1); // only the old chunks
    const removed = await exportCleanupTask(operations(), () => new Date(Date.now() + 2 * 3600_000)).run({
      db: t.db,
      signal,
    });
    expect(removed).toBe(2);
    // The current file of the succeeded operation stays and still downloads.
    expect(await t.db.collection(`${EXPORTS_BUCKET}.files`).countDocuments()).toBe(1);
    expect(
      (
        await http()
          .get(`/api/analytics/exports/${id}/file`)
          .set(await carol())
      ).status,
    ).toBe(200);
  });
});
