import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { parse } from 'yaml';
import { captureLogger, createTestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { createApp } from '../../../../src/create-app';
import { chapterOpeners, openersPipeline } from '../../../../src/modules/analytics/summary/chapter-openers';
import { runMigrations } from '../../../../src/migrations/run-migrations';

// #1061: getUseSummary of the app as main.ts builds it (real matrix, real Mongo), over seeded documents of every module.

const repoRoot = path.resolve(__dirname, '../../../../../..');
let t: TestDatabase;
let app: INestApplication;
let issuer: Awaited<ReturnType<typeof createTestIssuer>>;

const now = new Date();
const recent = new Date(now.getTime() - 60_000);
const old = new Date(now.getTime() - 500 * 24 * 3600_000);
const month = (d: Date) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague', year: 'numeric', month: '2-digit' }).format(d);
const many = <T>(n: number, of: (i: number) => T) => Array.from({ length: n }, (_, i) => of(i));

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
  const put = (name: string, docs: Record<string, unknown>[]) => t.db.collection(name).insertMany(docs as never[]);
  await put('users', [
    ...many(23, (i) => ({ _id: `u${i}`, name: `Person ${i}`, roles: ['student'], lastSeen: recent })),
    { _id: 'gone', name: 'Person gone', roles: ['student'], lastSeen: old },
  ]);
  await put('chapters', [
    { _id: 'c1', name: 'Lebka', nameKey: 'lebka', state: 'published' },
    { _id: 'c2', name: 'Páteř', nameKey: 'pater', state: 'published' },
    { _id: 'c3', name: 'Koncept', nameKey: 'koncept', state: 'draft' },
  ]);
  await put('models_models', [{ _id: 'm1', state: 'draft' }]);
  await put('quizzes_quizzes', [{ _id: 'q1', state: 'published' }]);
  await put('courses_courses', [
    { _id: 'k1', name: 'Anatomie', nameKey: 'anatomie', state: 'published', chapterIds: ['c1'] },
    { _id: 'k2', name: 'Seminář', nameKey: 'seminar', state: 'published', chapterIds: ['c2'] },
    { _id: 'k3', name: 'Rozpracovaný', nameKey: 'rozpracovany', state: 'draft', chapterIds: ['c1'] },
  ]);
  const result = (id: string, userId: string, chapterId: string, extra: Record<string, unknown> = {}) => ({
    _id: id,
    attemptId: id,
    userId,
    chapterId,
    quizId: 'q1',
    percentage: 80,
    created: recent,
    learner: true,
    ...extra,
  });
  await put('assessment_results', [
    ...many(11, (i) => result(`a${i}`, `student-${i}`, 'c1')),
    ...many(9, (i) => result(`b${i}`, `student-${i}`, 'c2')),
    // Neither a teacher's trial nor a result older than the range counts.
    result('staff', 'teacher-1', 'c2', { learner: false }),
    result('old', 'student-99', 'c2', { created: old }),
  ]);
  const opened = (k: string, chapterId: string) => ({
    _id: `${chapterId}-${k}`,
    k,
    v: 'experienced',
    o: { t: 'chapter', id: chapterId },
    ts: recent,
  });
  await put('analytics_statements', [
    ...many(11, (i) => opened(`pseudo-${i}`, 'c1')),
    // The same student again is one; pseudo-9 has an objection and is left out everywhere.
    { ...opened('pseudo-0', 'c1'), _id: 'again' },
    // Ten, one of them with an objection: nine are left.
    ...many(10, (i) => opened(`pseudo-${i}`, 'c2')),
    // Deleted chapters with more readers than any other take no place of the list.
    ...many(25, (d) => many(30, (i) => opened(`pseudo-${i}`, `c-deleted-${d}`))).flat(),
  ]);
  await put('analytics_preferences', [{ _id: 'pseudo-9', objection: true, updated: recent }]);

  issuer = await createTestIssuer();
  ({ app } = await createApp(
    {
      NODE_ENV: 'test',
      OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
      OIDC_JWKS_URI: 'http://127.0.0.1:9/auth/realms/mish/protocol/openid-connect/certs',
      MONGO_URL: t.url,
      WORKERS_ENABLED: 'false',
    },
    { keys: issuer.keys, logger: captureLogger().logger },
  ));
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await t?.close();
});

const get = async (sub?: string, roles: string[] = []) => {
  const req = request(app.getHttpServer()).get('/api/analytics/use-summary');
  return sub === undefined ? req : req.set('Authorization', `Bearer ${await issuer.token({ sub, roles })}`);
};

describe('getUseSummary', () => {
  it('is for the administrator only', async () => {
    expect((await get()).status).toBe(401);
    expect((await get('bart', ['student'])).status).toBe(403);
    expect((await get('alice', ['student', 'teacher'])).status).toBe(403);
  });

  it('answers anonymous counts by the contract', async () => {
    const res = await get('carol', ['student', 'admin']);
    expect(res.status).toBe(200);
    const body = res.body;
    const doc = parse(fs.readFileSync(path.join(repoRoot, 'docs/api/analytics.yaml'), 'utf8'));
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    (addFormats as unknown as (a: Ajv2020) => void)(ajv);
    ajv.addSchema(doc, 'analytics.yaml');
    const validate = ajv.getSchema('analytics.yaml#/components/schemas/UseSummary')!;
    expect(validate(body), JSON.stringify(validate.errors)).toBe(true);

    expect(body.content).toEqual({
      chapters: { published: 2, drafts: 1 },
      models: { published: 0, drafts: 1 },
      quizzes: { published: 1, drafts: 0 },
      courses: { published: 2, drafts: 1 },
    });
    expect(body.months).toHaveLength(12);
    // 23 seeded people and the asking administrator: 24 → 20. Refused requests record nobody.
    expect(body.months.at(-1)).toEqual({ month: month(recent), lastRequestPeople: 20, quizStudents: 10 });
    expect(body.months[0]).toMatchObject({ lastRequestPeople: null, quizStudents: null });
    expect(body.attempts).toBe(20);
    expect(body.courses.rows).toEqual([
      { courseId: 'k1', name: 'Anatomie', students: 10, attempts: 10, averagePercent: 80 },
      { courseId: 'k2', name: 'Seminář', students: null, attempts: null, averagePercent: null },
    ]);
    expect(body.readChapters.chapters).toEqual([{ chapterId: 'c1', name: 'Lebka', students: 10 }]);
    expect(JSON.stringify(body)).not.toMatch(/student-|teacher-|Person|pseudo-|"u\d"/);
  });

  it('reads the opened chapters through their own index, not every record of the year', async () => {
    const explained = await t.db
      .collection('analytics_statements')
      .aggregate(openersPipeline(old, 10, ['pseudo-9']))
      .explain('queryPlanner');
    expect(JSON.stringify(explained)).toContain('chapter_opened');
    expect((await chapterOpeners(t.db, old, 10)).length).toBe(26);
  });
});
