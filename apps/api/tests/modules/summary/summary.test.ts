import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createTestIssuer, captureLogger, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { createApp } from '../../../src/create-app';
import type { ChaptersPublishedCount } from '../../../src/modules/chapters';
import type { ModelsPublishedCount } from '../../../src/modules/models';
import type { QuizzesPublishedCount } from '../../../src/modules/quizzes';
import { SUMMARY_TTL_MS, SummaryService } from '../../../src/modules/summary/summary.service';

// #254, NAV-008: the public counts of published content for the landing page. The HTTP tests run the whole app
// (createApp, real matrix and guard) over a Testcontainers Mongo into which documents are written directly, so the
// counts are checked against what the three collections hold; the cache tests use the service with fake counters and a
// fake clock.

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

const env = (mongoUrl: string) => ({
  NODE_ENV: 'test',
  OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
  OIDC_JWKS_URI: 'http://127.0.0.1:9/auth/realms/mish/protocol/openid-connect/certs',
  MONGO_URL: mongoUrl,
  WORKERS_ENABLED: 'false',
});

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  ({ app } = await createApp(env(t.url), { keys: issuer.keys, logger: captureLogger().logger }));
  await app.init();
  // Models: published with files (counted), published without files (a first upload still processing), draft.
  await t.db.collection('models_models').insertMany([
    { _id: new ObjectId(), state: 'published', files: { id: 'f-1' } },
    { _id: new ObjectId(), state: 'published', files: { id: 'f-2' } },
    { _id: new ObjectId(), state: 'published', files: null },
    { _id: new ObjectId(), state: 'draft', files: { id: 'f-3' } },
  ] as never[]);
  await t.db.collection('chapters').insertMany([
    { _id: 'ch-1', state: 'published' },
    { _id: 'ch-2', state: 'published' },
    { _id: 'ch-3', state: 'published' },
    { _id: 'ch-4', state: 'draft' },
    { _id: 'ch-5', state: 'draft' },
  ] as never[]);
  await t.db.collection('quizzes_quizzes').insertMany([
    { _id: 'q-1', state: 'published' },
    { _id: 'q-2', state: 'draft' },
  ] as never[]);
});
afterAll(async () => {
  await app.close();
  await t.close();
});

const http = () => request(app.getHttpServer());

describe('NAV-008: GET /api/summary counts published content for everyone', () => {
  it('NAV-008: only published items are counted (a model also needs its files), nothing else is in the answer', async () => {
    const res = await http().get('/api/summary');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ models: 2, chapters: 3, quizzes: 1 });
    expect(res.headers['cache-control']).toBe('public, max-age=60');
  });

  it('NAV-008: needs no token, and a token (valid or broken) changes nothing', async () => {
    const token = await issuer.token({ sub: 'alice-sub', roles: ['student', 'teacher', 'admin'] });
    const answers = await Promise.all([
      http().get('/api/summary'),
      http().get('/api/summary').set('Authorization', `Bearer ${token}`),
      http().get('/api/summary').set('Authorization', 'Bearer not-a-token'),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual(answers[0]!.body);
    }
  });

  // A write is not routed: 405 with Allow GET, HEAD for a signed-in caller, 401 before that for anyone else (#368).
  it('NAV-008: only GET exists (a write is not routed)', async () => {
    const token = await issuer.token({ sub: 'alice-sub', roles: ['student', 'teacher', 'admin'] });
    for (const send of [
      () => http().post('/api/summary').send({}),
      () => http().put('/api/summary').send({}),
      () => http().delete('/api/summary'),
    ]) {
      expect((await send()).status).toBe(401);
      const res = await send().set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(405);
      expect(res.headers['allow']).toBe('GET, HEAD');
    }
  });

  it('NAV-008: the answer holds three integers and no other property (no id, name or text)', async () => {
    const body = (await http().get('/api/summary')).body as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['chapters', 'models', 'quizzes']);
    for (const value of Object.values(body)) expect(Number.isInteger(value)).toBe(true);
  });
});

describe('NAV-008: the counts are cached for SUMMARY_TTL_MS and a failure is not', () => {
  const setup = (counts = { models: 1, chapters: 2, quizzes: 3 }) => {
    const calls = { models: 0, chapters: 0, quizzes: 0 };
    const state = { now: 1_000_000, counts, failNext: false };
    const service = new SummaryService(
      {
        countPublished: async () => {
          calls.models++;
          if (state.failNext) throw new Error('db down');
          return state.counts.models;
        },
      } as ModelsPublishedCount,
      {
        countPublished: async () => {
          calls.chapters++;
          return state.counts.chapters;
        },
      } as ChaptersPublishedCount,
      {
        countPublished: async () => {
          calls.quizzes++;
          return state.counts.quizzes;
        },
      } as QuizzesPublishedCount,
      () => state.now,
    );
    return { service, calls, state };
  };

  it('NAV-008: a second request inside the TTL does not ask the database again and returns the same numbers', async () => {
    const { service, calls, state } = setup();
    expect(await service.get()).toEqual({ models: 1, chapters: 2, quizzes: 3 });
    state.counts = { models: 9, chapters: 9, quizzes: 9 };
    state.now += SUMMARY_TTL_MS - 1;
    expect(await service.get()).toEqual({ models: 1, chapters: 2, quizzes: 3 });
    expect(calls).toEqual({ models: 1, chapters: 1, quizzes: 1 });
  });

  it('NAV-008: after the TTL the counts are read again', async () => {
    const { service, calls, state } = setup();
    await service.get();
    state.counts = { models: 4, chapters: 5, quizzes: 6 };
    state.now += SUMMARY_TTL_MS;
    expect(await service.get()).toEqual({ models: 4, chapters: 5, quizzes: 6 });
    expect(calls).toEqual({ models: 2, chapters: 2, quizzes: 2 });
  });

  it('NAV-008: concurrent requests on an empty cache share one set of queries', async () => {
    const { service, calls } = setup();
    const all = await Promise.all([service.get(), service.get(), service.get(), service.get()]);
    expect(new Set(all.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(calls).toEqual({ models: 1, chapters: 1, quizzes: 1 });
  });

  it('NAV-008: a failed read is not cached: the next request asks again and succeeds', async () => {
    const { service, calls, state } = setup();
    state.failNext = true;
    await expect(service.get()).rejects.toThrow('db down');
    state.failNext = false;
    expect(await service.get()).toEqual({ models: 1, chapters: 2, quizzes: 3 });
    expect(calls.models).toBe(2);
  });
});
