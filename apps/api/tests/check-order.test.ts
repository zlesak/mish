import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { parse } from 'yaml';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OperationMetadata } from '@mish/service-kit';
import { captureLogger, createTestIssuer } from '@mish/service-kit/testing';
import { createApp } from '../src/create-app';

// checkOrder `method` (405) and `media-type` (415) on the app as main.ts builds it (#368): 401 → 405 → 415 → role →
// load → condition → validation. Nothing here reaches Mongo (nothing listens on its port): every answer under test
// comes before the load step, or from a check that runs before the service touches the database.
const env = {
  NODE_ENV: 'test',
  OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
  OIDC_JWKS_URI: 'http://127.0.0.1:9/auth/realms/mish/protocol/openid-connect/certs',
  MONGO_URL: 'mongodb://127.0.0.1:9/mish',
  OUTBOUND_TIMEOUT_MS: '300',
};

const METHODS = ['get', 'put', 'post', 'delete', 'patch'] as const;
interface ContractOp {
  readonly operationId: string;
  readonly method: string;
  readonly path: string;
  readonly routed: boolean;
  readonly bodyType: string | undefined;
}

/** Every operation of docs/api: routed = the app serves it (not x-mish-status planned, not x-mish-placeholder). */
function contractOperations(): ContractOp[] {
  const apiDir = path.resolve(__dirname, '../../../docs/api');
  return fs
    .readdirSync(apiDir)
    .filter((f) => f.endsWith('.yaml'))
    .flatMap((f) => {
      const doc = parse(fs.readFileSync(path.join(apiDir, f), 'utf8')) as {
        paths?: Record<string, Record<string, Record<string, unknown>>>;
      };
      return Object.entries(doc.paths ?? {}).flatMap(([p, item]) =>
        METHODS.filter((m) => item[m] !== undefined).map((m) => {
          const o = item[m]!;
          const content = (o['requestBody'] as { content?: Record<string, unknown> } | undefined)?.content;
          return {
            operationId: o['operationId'] as string,
            method: m.toUpperCase(),
            path: `/api${p}`,
            routed: o['x-mish-status'] !== 'planned' && o['x-mish-placeholder'] === undefined,
            bodyType: content === undefined ? undefined : Object.keys(content)[0],
          };
        }),
      );
    });
}

const ID = 'a'.repeat(24);
const concrete = (contractPath: string) => contractPath.replace(/\{[^}]+\}/g, ID);
/** Whether a URL is an instance of a contract path, segment by segment (`{param}` takes any one segment). */
const instanceOf = (contractPath: string, url: string) => {
  const want = contractPath.split('/');
  const have = url.split('/');
  return (
    want.length === have.length &&
    want.every((segment, i) => (/^\{[^}]+\}$/.test(segment) ? have[i] !== '' : segment === have[i]))
  );
};

let app: INestApplication;
const tokens: Record<string, string> = {};
const http = () => request(app.getHttpServer());
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

beforeAll(async () => {
  const issuer = await createTestIssuer();
  ({ app } = await createApp(env, { keys: issuer.keys, logger: captureLogger().logger }));
  await app.init();
  tokens['student'] = await issuer.token({ sub: 'bart-sub', roles: ['student'] });
  tokens['teacher'] = await issuer.token({ sub: 'alice-sub', roles: ['student', 'teacher'] });
});
afterAll(() => app.close());

describe('checkOrder method: 405 with Allow on a known path, after 401 (#368)', () => {
  it('an operation the contract does not have: 401 without a token, 405 with Allow when signed in', async () => {
    const anonymous = await http().delete('/api/chapters');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.code).toBe('UNAUTHENTICATED');

    const res = await http().delete('/api/chapters').set(as('student'));
    expect(res.status).toBe(405);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.headers['allow']).toBe('GET, HEAD, POST');
    expect(res.body).toMatchObject({ type: 'about:blank', title: 'Method not allowed', status: 405 });
    expect(res.body.code).toBe('REQUEST_INVALID');
  });

  it('the open paths too: the probe and the public RUM intake are 401 before 405', async () => {
    expect((await http().post('/api/health')).status).toBe(401);
    expect((await http().get('/api/rum')).status).toBe(401);
    const rum = await http().get('/api/rum').set(as('student'));
    expect(rum.status).toBe(405);
    expect(rum.headers['allow']).toBe('POST');
    expect((await http().head('/api/health')).status).toBe(200);
  });

  it('405 comes before the body: a wrong method with a body of any type is 405, not 415 or 413', async () => {
    const res = await http()
      .patch('/api/chapters')
      .set(as('teacher'))
      .set('Content-Type', 'text/plain')
      .send('x'.repeat(200_000));
    expect(res.status).toBe(405);
  });

  it('an unknown path stays 404, with or without a token, for any method', async () => {
    for (const r of [
      http().delete('/api/nothing-here'),
      http().delete('/api/nothing-here').set(as('teacher')),
      http().get(`/api/chapters/${ID}/nothing`).set(as('teacher')),
      http().options('/api/nothing-here').set(as('teacher')),
      // #773: the removed public summary is an unknown path like any other.
      http().get('/api/summary'),
      http().get('/api/summary').set(as('student')),
      http().post('/api/summary'),
      http().post('/api/summary').set(as('teacher')),
    ]) {
      const res = await r;
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
    }
  });

  it('Allow on every contract path is what the contracts declare for it (routed operations, HEAD with GET)', async () => {
    const ops = contractOperations();
    const routed = ops.filter((o) => o.routed);
    expect(routed.length).toBeGreaterThan(90);
    const paths = [...new Set(ops.map((o) => o.path))];
    const mismatches: string[] = [];
    for (const p of paths) {
      const url = concrete(p);
      // Every contract path that matches this URL (a static path also matches a sibling `{id}` path, as in Express).
      const declared = new Set(routed.filter((o) => instanceOf(o.path, url)).map((o) => o.method));
      if (declared.has('GET')) declared.add('HEAD');
      // TRACE: no contract operation uses it, so it is a wrong method on every known path.
      const res = await http().trace(url).set(as('student'));
      if (declared.size === 0) {
        if (res.status !== 404) mismatches.push(`${url}: ${res.status}, expected 404 (nothing routed)`);
        continue;
      }
      const expected = [...declared].sort().join(', ');
      if (res.status !== 405 || res.headers['allow'] !== expected) {
        mismatches.push(`${url}: ${res.status} Allow ${String(res.headers['allow'])}, expected 405 Allow ${expected}`);
      }
    }
    expect(mismatches).toEqual([]);
  });
});

describe('checkOrder media-type: a JSON operation takes only application/json (#368)', () => {
  it('another Content-Type is 401 without a token, then 415 before the role gate', async () => {
    expect((await http().post('/api/chapters').set('Content-Type', 'text/plain').send('{}')).status).toBe(401);
    const res = await http().post('/api/chapters').set(as('teacher')).set('Content-Type', 'text/plain').send('{}');
    expect(res.status).toBe(415);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({ type: 'about:blank', title: 'Unsupported media type', status: 415 });
    // A student has no role for createChapter: 415 still comes first; as JSON the role gate answers.
    expect(
      (await http().post('/api/chapters').set(as('student')).set('Content-Type', 'text/plain').send('{}')).status,
    ).toBe(415);
    const json = await http().post('/api/chapters').set(as('student')).send({});
    expect(json.status).toBe(403);
    expect(json.body.code).toBe('ROLE_REQUIRED');
  });

  it('form-urlencoded is not parsed for a JSON operation: 415 (and 401 without a token)', async () => {
    expect((await http().post('/api/chapters').type('form').send('title=Form')).status).toBe(401);
    expect((await http().post('/api/chapters').set(as('teacher')).type('form').send('title=Form')).status).toBe(415);
    expect((await http().put(`/api/chapters/${ID}`).set(as('teacher')).type('form').send('title=Form')).status).toBe(
      415,
    );
    // The public RUM intake has no token to check: 415 directly.
    expect((await http().post('/api/rum').type('form').send('a=1')).status).toBe(415);
    expect((await http().post('/api/rum').set('Content-Type', 'text/plain').send('{}')).status).toBe(415);
  });

  it('a form body is never read before authentication: anonymous 200 kB urlencoded is 401, not 413 or 400', async () => {
    // POST /api/courses has no path body limit, so only a form parser (none in the app) could read this body.
    const res = await http()
      .post('/api/courses')
      .type('form')
      .send(`name=${'x'.repeat(200_000)}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('UNAUTHENTICATED');
  });

  it('multipart to a JSON operation is 415; the multipart operations keep their own answer to a JSON body', async () => {
    const multipart = await http()
      .post('/api/models')
      .set(as('teacher'))
      .set('Idempotency-Key', 'k'.repeat(16))
      .attach('file', Buffer.from('x'), 'a.glb');
    expect(multipart.status).toBe(415);
    // uploadModelFile reads the stream itself: a JSON body reaches it and it answers MULTIPART_REQUIRED, as before.
    const upload = await http()
      .post('/api/models/uploads')
      .set(as('teacher'))
      .set('Idempotency-Key', '00000000-0000-4000-8000-000000000368')
      .send({ file: 'x' });
    expect(upload.status).toBe(400);
    expect(upload.body.errors).toEqual([{ pointer: '', code: 'MULTIPART_REQUIRED' }]);
  });

  it('every contract operation with a JSON request body is a route that takes the body; multipart ones read the stream', () => {
    const bodies = new Map(
      contractOperations()
        .filter((o) => o.routed && o.bodyType !== undefined)
        .map((o) => [o.operationId, o.bodyType]),
    );
    expect([...bodies.values()].filter((t) => t === 'multipart/form-data').length).toBeGreaterThanOrEqual(3);
    const scanner = app.get(MetadataScanner);
    const takes = new Map<string, boolean>();
    for (const wrapper of app.get(DiscoveryService).getControllers()) {
      const instance = wrapper.instance as object | undefined;
      if (instance === undefined || instance === null) continue;
      const prototype = Object.getPrototypeOf(instance) as object;
      for (const name of scanner.getAllMethodNames(prototype)) {
        const handler = (prototype as Record<string, object>)[name] as object;
        const op = (Reflect.getMetadata('mish:operation', handler) ?? {}) as Partial<OperationMetadata>;
        const publicOp = Reflect.getMetadata('mish:public-operation', handler) as string | undefined;
        const id = op.operationId ?? publicOp;
        if (id === undefined) continue;
        const args = (Reflect.getMetadata(ROUTE_ARGS_METADATA, wrapper.metatype as object, name) ?? {}) as object;
        const body = Object.keys(args).some((k) => k.split(':')[0] === String(RouteParamtypes.BODY));
        takes.set(id, (takes.get(id) ?? false) || body);
      }
    }
    const wrong = [...bodies].flatMap(([id, type]) => {
      if (!takes.has(id)) return [`${id}: no route`];
      const expected = type === 'application/json';
      return takes.get(id) === expected
        ? []
        : [`${id}: ${type}, but the route ${expected ? 'takes no' : 'takes a'} @Body`];
    });
    expect(wrong).toEqual([]);
  });
});
