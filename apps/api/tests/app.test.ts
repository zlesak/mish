import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { parse } from 'yaml';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ConfigError,
  keycloakCheck,
  LearningEventPublisher,
  mongoCheck,
  type HealthCheck,
  type OperationMetadata,
} from '@mish/service-kit';
import { captureLogger, createTestIssuer } from '@mish/service-kit/testing';
import { MongoClient } from 'mongodb';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createApp } from '../src/create-app';

// The app as main.ts builds it (createApp: config from the environment, real matrix, real Mongo client), with only the
// JWKS, the logger and, per test, the health checks swapped.
const env = {
  NODE_ENV: 'test',
  OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
  OIDC_JWKS_URI: 'http://127.0.0.1:9/auth/realms/mish/protocol/openid-connect/certs',
  // Nothing listens on port 9 (discard): this Mongo is "down".
  MONGO_URL: 'mongodb://127.0.0.1:9/mish',
  OUTBOUND_TIMEOUT_MS: '300',
};
const up: HealthCheck = { name: 'keycloak', check: async () => undefined };

async function start(healthChecks?: readonly HealthCheck[]): Promise<INestApplication> {
  const issuer = await createTestIssuer();
  const { app } = await createApp(env, {
    keys: issuer.keys,
    logger: captureLogger().logger,
    ...(healthChecks ? { healthChecks } : {}),
  });
  await app.init();
  return app;
}

describe('api app', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await start();
  });
  afterAll(() => app.close());

  // nginx (infra, W2) forwards the full /api/... path and the compose healthcheck + smoke probe /api/health.
  // version = RELEASE_COMMIT, the git SHA the image was built from (infra/docker, W11); "dev" outside an image.
  it('GET /api/health returns 200 {status:"UP", version}', async () => {
    const res = await request(app.getHttpServer()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'UP', version: 'dev' });
  });

  // ADR 0008 R72, ASM-066, CH-036 (DEVCR-AN-3 MAJOR-1): the T1 producers take the publisher as @Optional() so module
  // tests without analytics need not provide it – which means a lost provider in the app would silently record nothing.
  // Here the app as main.ts builds it must hand both producers the one publisher the global `analytics` module provides.
  it('AN-3: AttemptsService and ReadingService get the app LearningEventPublisher (no silent loss of T1 events)', () => {
    const publisher = app.get(LearningEventPublisher, { strict: false });
    expect(publisher).toBeInstanceOf(LearningEventPublisher);
    // By class name through discovery: the test may not import module internals (AR-03, only index.ts is public).
    const producers = new Map(
      app
        .get(DiscoveryService)
        .getProviders()
        .flatMap((w) =>
          w.instance && ['AttemptsService', 'ReadingService'].includes(w.name) ? [[w.name, w.instance]] : [],
        ),
    );
    expect([...producers.keys()].sort()).toEqual(['AttemptsService', 'ReadingService']);
    for (const [name, service] of producers) {
      expect((service as { learning?: unknown }).learning, name).toBe(publisher);
    }
  });

  it('trusts X-Forwarded-For of exactly one proxy hop (nginx, T-B2-02)', () => {
    const express = (app as NestExpressApplication).getHttpAdapter().getInstance();
    const trust = express.get('trust proxy fn') as (addr: string, hop: number) => boolean;
    // hop 0 = the TCP peer (nginx), hop 1 = whatever the client wrote into X-Forwarded-For before nginx.
    expect(trust('172.18.0.5', 0)).toBe(true);
    expect(trust('203.0.113.7', 1)).toBe(false);
  });

  // nginx hides /api/health/* from outside; a differently cased path must not reach the probes either (DEVCR-V4 M1).
  it.each([
    '/api/Health/ready',
    '/api/HEALTH/live',
    '/api/HEALTH',
    '/API/health',
    '/api/Ping',
    '/api/ping/',
    '/api/health/',
  ])('routes case- and slash-sensitively (DEVCR-V4 M1, r2-m3): %s is 404', async (path) => {
    expect((await request(app.getHttpServer()).get(path)).status).toBe(404);
  });

  // W12's public routes under W11's strict, case-sensitive routing: exact spellings resolve, others are 404.
  it('GET /api/flags resolves exactly; /api/flags/ and /api/Flags are 404', async () => {
    expect((await request(app.getHttpServer()).get('/api/flags')).status).toBe(200);
    expect((await request(app.getHttpServer()).get('/api/flags/')).status).toBe(404);
    expect((await request(app.getHttpServer()).get('/api/Flags')).status).toBe(404);
  });

  it('POST /api/rum reaches the RUM intake (not 404) and keeps its 8 kB body limit; /api/rum/ and /api/RUM are 404', async () => {
    const http = request(app.getHttpServer());
    expect((await http.post('/api/rum').send({})).status).not.toBe(404);
    expect(
      (
        await http
          .post('/api/rum')
          .set('Content-Type', 'application/json')
          .send(`{"x":"${'a'.repeat(9000)}"}`)
      ).status,
    ).toBe(413);
    expect((await http.post('/api/rum/').send({})).status).toBe(404);
    expect((await http.post('/api/RUM').send({})).status).toBe(404);
  });

  // ADR 0007 „Kontrakty dopředu“ (DEVCR-V11-1 M1): x-mish-status: planned means "no route yet". The module pins skip
  // planned operations, so a route that serves one would lose its generated matrix cases silently. The implementing
  // item must drop the marker together with adding the route.
  it('no route of the app serves an operation the contract marks x-mish-status: planned', () => {
    const scanner = app.get(MetadataScanner);
    const served = new Set<string>();
    for (const wrapper of app.get(DiscoveryService).getControllers()) {
      const instance = wrapper.instance as object | undefined;
      if (instance === undefined || instance === null) continue;
      const prototype = Object.getPrototypeOf(instance) as object;
      for (const name of scanner.getAllMethodNames(prototype)) {
        const handler = (prototype as Record<string, object>)[name] as object;
        const op = (Reflect.getMetadata('mish:operation', handler) ??
          Reflect.getMetadata('mish:operation', wrapper.metatype as object)) as OperationMetadata | undefined;
        if (op !== undefined) served.add(op.operationId);
      }
    }
    // Not vacuous: the scan finds the routes of the modules (a renamed metadata key would find none).
    expect([...served]).toEqual(
      expect.arrayContaining([
        'getChapter',
        'listQuizzes',
        'listUsers',
        'getQuizAttempt',
        // AN-5: the teacher analytics routes live in AnalyticsTeacherModule; dropping it from AppModule must fail here
        'getChapterReach',
        'getModelProblemAreas',
        'getQuizStudyImpact',
        // #1061: the summary of use lives in UseSummaryModule
        'getUseSummary',
        'getPersonAccess',
        // AN-6: "Moje studium" lives in AnalyticsMeModule; dropping it from AppModule must fail here
        'getMyLearningSummary',
        // AN-9: the research export lives in LearningExportModule
        'startLearningExport',
        'downloadLearningExport',
        // AN-8: "Data o mém učení" and the objection, also in AnalyticsMeModule
        'getMyLearningData',
        'updateMyLearningPreferences',
        // PV-3: courses and the teacher search
        'listCourses',
        'getCourse',
        'createCourseAccessGrant',
        'searchTeachers',
      ]),
    );
    const apiDir = path.resolve(__dirname, '../../../docs/api');
    const planned = fs
      .readdirSync(apiDir)
      .filter((f) => f.endsWith('.yaml'))
      .flatMap((f) => {
        const doc = parse(fs.readFileSync(path.join(apiDir, f), 'utf8')) as {
          paths?: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string }>>;
        };
        return Object.values(doc.paths ?? {}).flatMap((item) =>
          Object.values(item)
            .filter((o) => o['x-mish-status'] === 'planned' && typeof o.operationId === 'string')
            .map((o) => o.operationId as string),
        );
      });
    // Not vacuous either: the enrollments of course.yaml stay planned after Po v1 (R85, 4 operations); each item that
    // implements its operations drops their markers (the courses with PV-3), so the count only shrinks to that floor.
    expect(planned.length).toBeGreaterThanOrEqual(4);
    expect(planned.filter((op) => served.has(op))).toEqual([]);
  });

  it('GET /api/health/live returns 200 {status:"UP"} without any dependency', async () => {
    const res = await request(app.getHttpServer()).get('/api/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'UP' });
  });

  it('serves nothing outside the /api prefix', async () => {
    const res = await request(app.getHttpServer()).get('/health');
    expect(res.status).toBe(404);
  });

  it('GET /api/ping reaches PingService injected by type (decorator metadata under Vitest + SWC)', async () => {
    const res = await request(app.getHttpServer()).get('/api/ping');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ pong: true });
  });

  it('every response carries X-Request-Id', async () => {
    const res = await request(app.getHttpServer()).get('/api/health').set('X-Request-Id', 'abc-123');
    expect(res.headers['x-request-id']).toBe('abc-123');
  });

  // #367: API answers are not kept by any cache unless the operation names its own policy; no X-Powered-By.
  it('a JSON answer carries Cache-Control: no-store and no X-Powered-By', async () => {
    const res = await request(app.getHttpServer()).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it.each([
    ['401 without a token', (http: ReturnType<typeof request>) => http.get('/api/chapters'), 401],
    ['404 for an unknown route', (http: ReturnType<typeof request>) => http.get('/api/nothing-here'), 404],
    [
      '413 over the RUM body limit',
      (http: ReturnType<typeof request>) =>
        http
          .post('/api/rum')
          .set('Content-Type', 'application/json')
          .send(`{"x":"${'a'.repeat(9000)}"}`),
      413,
    ],
  ] as const)('a problem+json answer (%s) carries no-store and no X-Powered-By', async (_, send, status) => {
    const res = await send(request(app.getHttpServer()));
    expect(res.status).toBe(status);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('an operation with its own cache policy keeps it: GET /api/flags stays public, max-age=60', async () => {
    const res = await request(app.getHttpServer()).get('/api/flags');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});

describe('readiness GET /api/health/ready', () => {
  it('503 DOWN when Mongo does not answer (real driver, nothing on the port), Keycloak up', async () => {
    const client = new MongoClient(env.MONGO_URL, { serverSelectionTimeoutMS: 300 });
    const app = await start([mongoCheck(client), up]);
    const res = await request(app.getHttpServer()).get('/api/health/ready');
    expect(res.status).toBe(503);
    // Only UP/DOWN: the endpoint is anonymous, so no error class names or messages (W4-4).
    expect(res.body).toEqual({ status: 'DOWN', checks: { mongo: 'DOWN', keycloak: 'UP' } });
    await client.close();
    await app.close();
  });

  it('503 when Keycloak JWKS does not answer', async () => {
    const app = await start([{ name: 'mongo', check: async () => undefined }, keycloakCheck(env.OIDC_JWKS_URI)]);
    const res = await request(app.getHttpServer()).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.checks.keycloak).toBe('DOWN');
    expect(JSON.stringify(res.body)).not.toMatch(/Error|fetch|ECONN/);
    await app.close();
  });

  it('200 UP when every dependency answers', async () => {
    const app = await start([{ name: 'mongo', check: async () => undefined }, up]);
    const res = await request(app.getHttpServer()).get('/api/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'UP', checks: { mongo: 'UP', keycloak: 'UP' } });
    await app.close();
  });

  it('caches the result for ~2 s, so anonymous probes cannot drive a Mongo ping and JWKS fetch per request (W4-4)', async () => {
    let calls = 0;
    const counted: HealthCheck = { name: 'mongo', check: async () => void calls++ };
    const app = await start([counted, up]);
    for (let i = 0; i < 5; i++) expect((await request(app.getHttpServer()).get('/api/health/ready')).status).toBe(200);
    expect(calls).toBe(1);
    await app.close();
  });

  it('concurrent probes share one run of the checks (single-flight, R2-5)', async () => {
    let calls = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: HealthCheck = {
      name: 'mongo',
      check: async () => {
        calls++;
        await gate;
      },
    };
    const app = await start([slow, up]);
    const pending = Array.from({ length: 5 }, () =>
      request(app.getHttpServer())
        .get('/api/health/ready')
        .then((r) => r.status),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    release();
    expect(await Promise.all(pending)).toEqual([200, 200, 200, 200, 200]);
    expect(calls).toBe(1);
    await app.close();
  });

  it('the default checks (no override) are Mongo and Keycloak, and report DOWN here', async () => {
    const app = await start();
    const res = await request(app.getHttpServer()).get('/api/health/ready');
    expect(res.status).toBe(503);
    expect(Object.keys(res.body.checks).sort()).toEqual(['keycloak', 'mongo']);
    await app.close();
  });
});

describe('version in GET /api/health', () => {
  it('is RELEASE_COMMIT and nothing else is added', async () => {
    const sha = '2bd33ca0123456789abcdef0123456789abcdef0';
    const issuer = await createTestIssuer();
    const { app } = await createApp(
      { ...env, RELEASE_COMMIT: sha },
      { keys: issuer.keys, logger: captureLogger().logger },
    );
    await app.init();
    const res = await request(app.getHttpServer()).get('/api/health');
    expect(res.body).toEqual({ status: 'UP', version: sha });
    await app.close();
  });
});

describe('startup with a bad environment (KD-05)', () => {
  it.each([
    ['missing OIDC_ISSUER', { ...env, OIDC_ISSUER: undefined }],
    ['MONGO_URL not a Mongo URL', { ...env, MONGO_URL: 'localhost' }],
    ['PORT out of range', { ...env, PORT: '0' }],
    ['RELEASE_COMMIT not a full git SHA', { ...env, RELEASE_COMMIT: 'abc1234' }],
  ])('refuses to start: %s', async (_, bad) => {
    await expect(createApp(bad)).rejects.toBeInstanceOf(ConfigError);
  });
});
