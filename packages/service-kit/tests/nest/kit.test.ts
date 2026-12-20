import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Injectable,
  Module,
  Post,
  Put,
  Res,
  Req,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { Request, Response } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { Principal } from '../../src/auth/principal';
import type { ResourceFacts } from '../../src/authz/engine';
import { parseMatrix } from '../../src/authz/matrix';
import { remoteKeys } from '../../src/auth/jwks';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '../../src/testing';
import {
  CurrentPrincipal,
  ListFilter,
  LoadedResource,
  Operation,
  Public,
  type PendingFilter,
  type ResourceLoader,
} from '../../src/nest/decorators';
import { RouteCheck } from '../../src/nest/route-check';
import { deferredJsonParser, UNREAD_BODY } from '../../src/nest/body';
import { applyServiceKit, ServiceKitModule } from '../../src/nest/service-kit.module';
import { ZodBody } from '../../src/nest/zod-body.pipe';
import { ProblemException } from '../../src/result/problem';

const matrix = parseMatrix(fs.readFileSync(path.join(__dirname, '../authz/__fixtures__/sample-matrix.yaml'), 'utf8'));

interface Sample {
  id: string;
  name: string;
  ownerId: string | null;
  state: 'draft' | 'published';
}

@Injectable()
class Samples {
  readonly items = new Map<string, Sample>();
}

@Injectable()
class SampleLoader implements ResourceLoader {
  constructor(private readonly samples: Samples) {}
  async load(req: Request): Promise<ResourceFacts | undefined> {
    const s = this.samples.items.get(String(req.params['id']));
    if (s === undefined) return undefined;
    return {
      entity: s,
      ownerId: s.ownerId,
      conditions: { published: s.state === 'published', draft: s.state === 'draft' },
      audit: { type: 'sample', id: s.id, name: s.name },
    };
  }
}

const nameBody = z.strictObject({ name: z.string().min(1).max(40) });

@Controller('samples')
class SampleController {
  constructor(private readonly samples: Samples) {}

  // A list: the guard cannot load "the" object, so the module applies the pending conditions as a query filter.
  @Get()
  @Operation('listSamples', { filter: true })
  list(@ListFilter() filter: PendingFilter) {
    return filter;
  }

  @Get(':id')
  @Operation('getSample', { load: SampleLoader })
  get(@LoadedResource() r: ResourceFacts) {
    return r.entity;
  }

  @Post()
  @Operation('createSample', { audit: { action: 'create', entity: 'sample' } })
  create(@Body(new ZodBody(nameBody)) body: z.infer<typeof nameBody>, @CurrentPrincipal() p: Principal) {
    const s: Sample = { id: `s${this.samples.items.size + 1}`, name: body.name, ownerId: p.sub, state: 'draft' };
    this.samples.items.set(s.id, s);
    return s;
  }

  @Put(':id')
  @Operation('updateSample', { load: SampleLoader, audit: { action: 'update', entity: 'sample' } })
  update(@Body(new ZodBody(nameBody)) body: z.infer<typeof nameBody>, @LoadedResource() r: ResourceFacts) {
    const s = r.entity as Sample;
    s.name = body.name;
    return s;
  }

  // Takes the body raw (no ZodBody): breaks KD-03, but a malformed body must still not reach it as {} (R2-1).
  @Post(':id/raw')
  @Operation('updateSample', { load: SampleLoader })
  raw(@Body() body: unknown) {
    return { got: body };
  }

  // Takes the stream itself (an upload, multipart): no @Body, so the JSON media type does not apply.
  @Post(':id/upload')
  @Operation('updateSample', { load: SampleLoader })
  upload(@Req() req: Request) {
    return new Promise((resolve) => {
      let bytes = 0;
      req.on('data', (chunk: Buffer) => (bytes += chunk.length));
      req.on('end', () => resolve({ contentType: req.headers['content-type'], bytes }));
    });
  }

  @Post(':id/review')
  @Operation('reviewSample', { load: SampleLoader })
  review() {
    return { reviewed: true };
  }

  @Post('explode/now')
  @Operation('createSample', { audit: { action: 'create', entity: 'sample' } })
  explode(): never {
    throw new Error('database password is hunter2');
  }

  // A public operation (matrix `public:` list, R23): no token, still bound to an operationId.
  @Post('ingest')
  @Public('ingestSamples')
  ingest(@Body() body: unknown) {
    return { got: body };
  }
}

// A bare @Public() is for probes only: GET health, health/live, health/ready and ping.
@Controller('health')
@Public()
class ProbeController {
  @Get()
  open() {
    return { status: 'UP' };
  }

  // Operations with a cache policy of their own (#367): one by decorator, one on the response object.
  @Get('live')
  @Header('Cache-Control', 'public, max-age=60')
  cachedByDecorator() {
    return { status: 'UP' };
  }

  @Get('ready')
  cachedByResponse(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    return { status: 'UP' };
  }
}

// An operation with its own cacheable policy (as flags or summary): set before the handler, so it is on an error too.
@Controller('cached')
class CachedController {
  @Post('now')
  @Header('Cache-Control', 'public, max-age=60')
  @Operation('createSample')
  fail(): never {
    throw new ProblemException({ code: 'NOT_FOUND' });
  }
}

@Module({ controllers: [SampleController, ProbeController, CachedController], providers: [Samples, SampleLoader] })
class SampleModule {}

let app: INestApplication;
let issuer: TestIssuer;
let log: ReturnType<typeof captureLogger>;
let samples: Samples;
const tokens: Record<string, string> = {};

beforeAll(async () => {
  issuer = await createTestIssuer();
  log = captureLogger();
  const moduleRef = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({ config: testConfig(), matrix, logger: log.logger, keys: issuer.keys }),
      SampleModule,
    ],
  }).compile();
  app = applyServiceKit(moduleRef.createNestApplication({ logger: false }));
  await app.init();
  samples = app.get(Samples);
  tokens['alice'] = await issuer.token({ sub: 'alice-sub', roles: ['student', 'teacher'] });
  tokens['dave'] = await issuer.token({ sub: 'dave-sub', roles: ['student', 'teacher'] });
  tokens['bart'] = await issuer.token({ sub: 'bart-sub', roles: ['student'] });
  tokens['carol'] = await issuer.token({ sub: 'carol-sub', roles: ['student', 'admin'] });
});
afterAll(() => app.close());

beforeEach(() => {
  samples.items.clear();
  samples.items.set('s-alice', { id: 's-alice', name: 'Brain', ownerId: 'alice-sub', state: 'draft' });
  samples.items.set('s-pub', { id: 's-pub', name: 'Heart', ownerId: 'alice-sub', state: 'published' });
});

const http = () => request(app.getHttpServer());
const as = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` });

describe('checkOrder (AUTH-021) through the guard', () => {
  it('401 UNAUTHENTICATED without a token, as problem+json', async () => {
    const res = await http().get('/samples/s-pub');
    expect(res.status).toBe(401);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject({ status: 401, code: 'UNAUTHENTICATED', type: '/problems/unauthorized' });
  });

  it('401 for a forged signature, an expired token and a foreign issuer', async () => {
    for (const token of [
      await issuer.forgedToken({ roles: ['teacher'] }),
      await issuer.token({ expiresIn: -60 }),
      await issuer.token({ issuer: 'https://evil.example/realms/mish' }),
    ]) {
      expect((await http().get('/samples/s-pub').set('Authorization', `Bearer ${token}`)).status).toBe(401);
    }
  });

  it('D2: admin without teacher cannot create → 403 ROLE_REQUIRED params.roles [teacher], before the body is looked at', async () => {
    const res = await http().post('/samples').set(as('carol')).send({ bogus: true });
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ code: 'ROLE_REQUIRED', params: { roles: ['teacher'] } });
  });

  it('404 when the object does not exist (load step)', async () => {
    expect((await http().get('/samples/nope').set(as('alice'))).body).toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });

  it('AUTH-021: non-owner with an invalid body → 403 NOT_PERMITTED, not 400/422; owner with the same body → 400', async () => {
    const notOwner = await http().put('/samples/s-alice').set(as('dave')).send({ name: '' });
    expect(notOwner.status).toBe(403);
    expect(notOwner.body.code).toBe('NOT_PERMITTED');
    const owner = await http().put('/samples/s-alice').set(as('alice')).send({ name: '' });
    expect(owner.status).toBe(400);
    expect(owner.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ pointer: '/name' }] });
    expect(samples.items.get('s-alice')?.name).toBe('Brain');
  });

  it('D7: a draft is 404 for a student, with nothing that tells it from a missing object', async () => {
    const draft = await http().get('/samples/s-alice').set(as('bart'));
    const missing = await http().get('/samples/nope').set(as('bart'));
    expect(draft.status).toBe(404);
    const strip = (b: Record<string, unknown>) => ({ ...b, instance: undefined });
    expect(strip(draft.body)).toEqual(strip(missing.body));
    expect((await http().get('/samples/s-pub').set(as('bart'))).status).toBe(200);
  });

  it('an undecided cell (Q1) is denied; the decided admin cell is allowed', async () => {
    expect((await http().post('/samples/s-alice/review').set(as('alice'))).body.code).toBe('NOT_PERMITTED');
    expect((await http().post('/samples/s-alice/review').set(as('carol'))).status).toBe(201);
  });

  it('AUTH-021: malformed JSON is 401 for an anonymous caller and 403 for a non-owner, 400 only for the owner', async () => {
    const send = (who?: string) => {
      const r = http().put('/samples/s-alice').set('Content-Type', 'application/json');
      return (who === undefined ? r : r.set(as(who))).send('{"name": ');
    };
    expect((await send()).status).toBe(401);
    const notOwner = await send('dave');
    expect(notOwner.status).toBe(403);
    expect(notOwner.body.code).toBe('NOT_PERMITTED');
    const owner = await send('alice');
    expect(owner.status).toBe(400);
    expect(owner.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MALFORMED_JSON' }] });
  });

  it('R2-1: malformed JSON never reaches a handler that takes the body raw: 401 / 403 first, then 400', async () => {
    const send = (who?: string) => {
      const r = http().post('/samples/s-alice/raw').set('Content-Type', 'application/json');
      return (who === undefined ? r : r.set(as(who))).send('{"name": ');
    };
    expect((await send()).status).toBe(401);
    expect((await send('dave')).status).toBe(403);
    const owner = await send('alice');
    expect(owner.status).toBe(400);
    expect(owner.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MALFORMED_JSON' }] });
    // A well-formed body still arrives as sent.
    expect((await http().post('/samples/s-alice/raw').set(as('alice')).send({ a: 1 })).body).toEqual({ got: { a: 1 } });
  });

  it('R2-7: a body over the limit is refused before auth with a matching title', async () => {
    const res = await http()
      .post('/samples/s-alice/raw')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ big: 'x'.repeat(200_000) }));
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({
      status: 413,
      title: 'Payload too large',
      type: 'about:blank',
      code: 'REQUEST_INVALID',
    });
    // An unsupported charset is a header, not a cost: it waits for authentication like any other media type (#368).
    const enc = (who?: string) => {
      const r = http().post('/samples/s-alice/raw').set('Content-Type', 'application/json; charset=koi8-r');
      return (who === undefined ? r : r.set(as(who))).send('{}');
    };
    expect((await enc()).status).toBe(401);
    const owner = await enc('alice');
    expect(owner.status).toBe(415);
    expect(owner.body).toMatchObject({ status: 415, title: 'Unsupported media type', type: 'about:blank' });
  });

  it('the Bearer scheme is case-insensitive (RFC 9110)', async () => {
    const res = await http().get('/samples/s-pub').set('Authorization', `bearer ${tokens['bart']}`);
    expect(res.status).toBe(200);
  });

  it('a list route gets the pending conditions to filter by: student only published, teacher unrestricted', async () => {
    const student = await http().get('/samples').set(as('bart'));
    expect(student.status).toBe(200);
    expect(student.body).toEqual({
      unrestricted: false,
      anyOf: [{ action: 'sample.read-published', role: 'student', when: ['published'] }],
    });
    expect((await http().get('/samples').set(as('alice'))).body).toEqual({ unrestricted: true, anyOf: [] });
  });

  it('public routes need no token: a probe and an operation from the matrix public list', async () => {
    expect((await http().get('/health')).body).toEqual({ status: 'UP' });
    const res = await http().post('/samples/ingest').send({ a: 1 });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ got: { a: 1 } });
  });
});

describe('checkOrder method (405) and media type (415), #368', () => {
  const problem = (status: number, title: string) => ({
    type: 'about:blank',
    title,
    status,
    code: 'REQUEST_INVALID',
  });

  it('a known path with a method it does not have: 401 without a token, 405 with Allow for a signed-in caller', async () => {
    const anonymous = await http().delete('/samples/s-pub');
    expect(anonymous.status).toBe(401);
    expect(anonymous.body.code).toBe('UNAUTHENTICATED');
    expect(anonymous.headers['allow']).toBeUndefined();
    const forged = await http()
      .delete('/samples/s-pub')
      .set('Authorization', `Bearer ${await issuer.forgedToken({ roles: ['teacher'] })}`);
    expect(forged.status).toBe(401);

    const res = await http().delete('/samples/s-pub').set(as('bart'));
    expect(res.status).toBe(405);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.headers['allow']).toBe('GET, HEAD, PUT');
    expect(res.body).toMatchObject(problem(405, 'Method not allowed'));
    // The collection has its own methods; a public operation's path counts like any other.
    const list = await http().patch('/samples').set(as('alice'));
    expect(list.status).toBe(405);
    expect(list.headers['allow']).toBe('GET, HEAD, POST');
    expect((await http().get('/samples/ingest/x').set(as('alice'))).status).toBe(404);
  });

  it('405 for a probe path too, and only after authentication', async () => {
    expect((await http().post('/health')).status).toBe(401);
    const res = await http().post('/health').set(as('bart'));
    expect(res.status).toBe(405);
    expect(res.headers['allow']).toBe('GET, HEAD');
  });

  it('405 comes before the media type and the body: a wrong method with any body is 405, never 415 or 413', async () => {
    const typed = await http().delete('/samples/s-alice').set(as('alice')).set('Content-Type', 'text/plain').send('x');
    expect(typed.status).toBe(405);
    const big = await http()
      .patch('/samples/s-alice')
      .set(as('alice'))
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ big: 'x'.repeat(200_000) }));
    expect(big.status).toBe(405);
    expect((await http().delete('/samples/s-alice').set('Content-Type', 'text/plain').send('x')).status).toBe(401);
  });

  it('an unknown path stays 404 for anyone and any method', async () => {
    for (const r of [
      http().delete('/nothing-here'),
      http().delete('/nothing-here').set(as('alice')),
      http().post('/samples/s-pub/nothing').set(as('alice')).send({ name: 'x' }),
      http().options('/nothing-here'),
    ]) {
      const res = await r;
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('NOT_FOUND');
      expect(res.headers['allow']).toBeUndefined();
    }
  });

  it('a path parameter that does not decode is left to the router (400), never a 500 from the gate', async () => {
    for (const r of [http().delete('/samples/%E0%A4%A').set(as('bart')), http().delete('/samples/%E0%A4%A')]) {
      const res = await r;
      expect(res.status).toBe(400);
      expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    }
  });

  it('HEAD is served wherever GET is (RFC 9110), through the guard; OPTIONS is a method like any other', async () => {
    expect((await http().head('/samples/s-pub').set(as('bart'))).status).toBe(200);
    expect((await http().head('/samples/s-pub')).status).toBe(401);
    expect((await http().head('/samples/s-alice').set(as('bart'))).status).toBe(404); // a draft (D7), as for GET
    expect((await http().options('/samples/s-pub')).status).toBe(401);
    const options = await http().options('/samples/s-pub').set(as('bart'));
    expect(options.status).toBe(405);
    expect(options.headers['allow']).toBe('GET, HEAD, PUT');
  });

  it('a JSON operation with another Content-Type: 401 first, then 415 before the role gate, the load and the cell', async () => {
    const plain = (path: string, who?: string, method: 'post' | 'put' = 'post') => {
      const r = http()[method](path).set('Content-Type', 'text/plain');
      return (who === undefined ? r : r.set(as(who))).send('{"name":"X"}');
    };
    expect((await plain('/samples')).status).toBe(401);
    const res = await plain('/samples', 'alice');
    expect(res.status).toBe(415);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.body).toMatchObject(problem(415, 'Unsupported media type'));
    // Before the role gate (bart is no teacher), the load (unknown id) and the cell (dave does not own s-alice).
    expect((await plain('/samples', 'bart')).status).toBe(415);
    expect((await plain('/samples/s-unknown', 'alice', 'put')).status).toBe(415);
    expect((await plain('/samples/s-alice', 'dave', 'put')).status).toBe(415);
    // The same requests as JSON go on to the rest of checkOrder.
    expect((await http().post('/samples').set(as('bart')).send({ name: 'X' })).status).toBe(403);
    expect((await http().put('/samples/s-alice').set(as('dave')).send({ name: 'X' })).status).toBe(403);
    expect((await http().put('/samples/s-unknown').set(as('alice')).send({ name: 'X' })).status).toBe(404);
    expect((await http().post('/samples').set(as('alice')).send({ name: 'X' })).status).toBe(201);
    // A charset parameter on application/json is fine; a JSON body without any Content-Type is not.
    const utf8 = await http()
      .post('/samples')
      .set(as('alice'))
      .set('Content-Type', 'application/json; charset=utf-8')
      .send('{"name":"Y"}');
    expect(utf8.status).toBe(201);
    // supertest types every string body, so this one goes out by hand.
    const server = app.getHttpServer();
    if (!server.listening) await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const untyped = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/samples',
          headers: { ...as('alice'), 'Content-Length': '12' },
        },
        (r) => {
          r.resume();
          resolve(r.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.end('{"name":"Z"}');
    });
    expect(untyped).toBe(415);
  });

  it('form-urlencoded is never parsed for a JSON operation: 415, and nothing reaches the handler', async () => {
    const before = samples.items.size;
    const form = await http().post('/samples').set(as('alice')).type('form').send('name=Form');
    expect(form.status).toBe(415);
    expect(samples.items.size).toBe(before);
    const raw = await http().post('/samples/s-alice/raw').set(as('alice')).type('form').send('a=1');
    expect(raw.status).toBe(415);
    expect((await http().post('/samples/s-alice/raw').type('form').send('a=1')).status).toBe(401);
  });

  it('a public JSON operation answers 415 to another media type (no token to check first)', async () => {
    expect((await http().post('/samples/ingest').set('Content-Type', 'text/plain').send('{"a":1}')).status).toBe(415);
    expect((await http().post('/samples/ingest').type('form').send('a=1')).status).toBe(415);
    expect((await http().post('/samples/ingest').send({ a: 1 })).status).toBe(201);
  });

  it('a route that takes the stream itself (multipart upload) keeps accepting multipart; a route without a body ignores the type', async () => {
    const upload = await http()
      .post('/samples/s-alice/upload')
      .set(as('alice'))
      .attach('file', Buffer.from('hello'), 'a.txt');
    expect(upload.status).toBe(201);
    expect(upload.body.contentType).toMatch(/^multipart\/form-data; boundary=/);
    expect(upload.body.bytes).toBeGreaterThan(5);
    // The rest of checkOrder is unchanged for it: no token 401, not the owner 403.
    expect((await http().post('/samples/s-alice/upload').attach('file', Buffer.from('x'), 'a.txt')).status).toBe(401);
    expect(
      (await http().post('/samples/s-alice/upload').set(as('dave')).attach('file', Buffer.from('x'), 'a.txt')).status,
    ).toBe(403);
    // Multipart sent to a JSON operation is 415.
    expect((await http().post('/samples').set(as('alice')).attach('file', Buffer.from('x'), 'a.txt')).status).toBe(415);
    const review = await http()
      .post('/samples/s-alice/review')
      .set(as('carol'))
      .set('Content-Type', 'text/plain')
      .send('x');
    expect(review.status).not.toBe(415);
  });
});

describe('logs and audit', () => {
  it('a denial writes an audit record "denied" with user.id, trace.id, entity and reason (AUD-005, AUD-003)', async () => {
    const before = log.lines().length;
    await http().put('/samples/s-alice').set(as('dave')).set('X-Request-Id', 'req-denied-1').send({ name: 'X' });
    const audit = log
      .lines()
      .slice(before)
      .filter((l) => l['event.dataset'] === 'mish.audit');
    expect(audit).toEqual([
      expect.objectContaining({
        'event.action': 'update',
        'event.outcome': 'denied',
        'user.id': 'dave-sub',
        'trace.id': 'req-denied-1',
        'mish.entity.type': 'sample',
        'mish.entity.id': 's-alice',
        'mish.entity.name': 'Brain',
        'mish.reason': expect.stringContaining('NOT_PERMITTED'),
      }),
    ]);
  });

  it('every line of a request is ECS JSON with trace.id and user.id; the request body never appears', async () => {
    const before = log.raw().length;
    const res = await http()
      .put('/samples/s-alice')
      .set(as('alice'))
      .set('X-Request-Id', 'req-body-1')
      .send({ name: 'SECRET-BODY-MARKER' });
    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toBe('req-body-1');
    // Make the race certain instead of rare: one background line of the relay inside the window, as in CI.
    log.logger.warn({ 'event.dataset': 'mish.outbox' }, 'outbox relay poll failed');
    const raw = log.raw().slice(before);
    expect(raw).not.toContain('SECRET-BODY-MARKER');
    expect(raw).not.toContain(tokens['alice']);
    const all = raw
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    // The slice can also hold lines of the kit's background loops: this app's workers poll an unreachable Mongo
    // (testConfig) and warn "outbox relay poll failed" / "queue poll failed" / "kit indexes not created yet" with no
    // request context, which is right for them (CI run 46266051232 caught one in the window). So the request's lines
    // are selected exactly, by its correlation id, and every other line must be such a background line: a line of this
    // request that lost its trace.id fails here instead of being skipped.
    const lines = all.filter((l) => l['trace.id'] === 'req-body-1');
    const others = all.filter((l) => l['trace.id'] !== 'req-body-1');
    for (const line of others) {
      expect(line['trace.id'], JSON.stringify(line)).toBeUndefined();
      expect(['mish.outbox', 'mish.queue'], JSON.stringify(line)).toContain(line['event.dataset']);
    }
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line).toMatchObject({ 'ecs.version': '8.11.0', 'trace.id': 'req-body-1', 'user.id': 'alice-sub' });
      expect(typeof line['@timestamp']).toBe('string');
      expect(typeof line['log.level']).toBe('string');
      expect(typeof line['message']).toBe('string');
    }
    expect(lines).toContainEqual(
      expect.objectContaining({
        'http.request.method': 'PUT',
        'url.path': '/samples/s-alice',
        'http.response.status_code': 200,
      }),
    );
  });

  it('an invalid X-Request-Id is replaced by a fresh one and returned (AUD-006)', async () => {
    const res = await http().get('/health').set('X-Request-Id', 'has space');
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('an unexpected error → 500 INTERNAL_ERROR with the correlation id, no internals; logged; audited as failure', async () => {
    const before = log.lines().length;
    const res = await http().post('/samples/explode/now').set(as('alice')).set('X-Request-Id', 'req-500');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      type: 'about:blank',
      title: 'Internal server error',
      status: 500,
      code: 'INTERNAL_ERROR',
      instance: 'req-500',
    });
    const lines = log.lines().slice(before);
    expect(lines).toContainEqual(
      expect.objectContaining({ 'log.level': 'error', error: expect.objectContaining({ type: 'Error' }) }),
    );
    expect(lines).toContainEqual(
      expect.objectContaining({
        'event.dataset': 'mish.audit',
        'event.action': 'create',
        'event.outcome': 'failure',
        'user.id': 'alice-sub',
      }),
    );
  });

  it('a problem is never cached: Cache-Control no-store even where the operation sets a public policy', async () => {
    const res = await http().post('/cached/now').set(as('alice'));
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(res.headers['cache-control']).toBe('no-store');
    const unexpected = await http().post('/samples/explode/now').set(as('alice'));
    expect(unexpected.headers['cache-control']).toBe('no-store');
  });

  it('an unknown route is a 404 problem', async () => {
    const res = await http().get('/nothing-here');
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });
});

// #367: an API answer is personal or changes with every write, so no cache may keep it unless the operation says so.
describe('default response headers (#367)', () => {
  it('a JSON answer carries Cache-Control: no-store and no X-Powered-By', async () => {
    const res = await http().get('/samples/s-pub').set(as('bart'));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^application\/json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it.each([
    ['401 without a token', () => http().get('/samples/s-pub'), 401],
    ['403 for a non-owner', () => http().put('/samples/s-alice').set(as('dave')).send({ name: 'x' }), 403],
    ['404 for an unknown route', () => http().get('/nothing-here'), 404],
    ['500 for an unexpected error', () => http().post('/samples/explode/now').set(as('alice')).send({}), 500],
    [
      '413 for a body over the limit (refused before Nest)',
      () =>
        http()
          .post('/samples/s-alice/raw')
          .set('Content-Type', 'application/json')
          .send(JSON.stringify({ big: 'x'.repeat(200_000) })),
      413,
    ],
  ] as const)('a problem+json answer (%s) carries no-store and no X-Powered-By', async (_, send, status) => {
    const res = await send();
    expect(res.status).toBe(status);
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  it('an operation that sets its own Cache-Control keeps it (by decorator and on the response)', async () => {
    const decorated = await http().get('/health/live');
    expect(decorated.status).toBe(200);
    expect(decorated.headers['cache-control']).toBe('public, max-age=60');
    const set = await http().get('/health/ready');
    expect(set.status).toBe(200);
    expect(set.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(set.headers['x-powered-by']).toBeUndefined();
  });
});

describe('startup route check (fail closed)', () => {
  @Controller('loose')
  class LooseController {
    @Get()
    get() {
      return 'no @Operation';
    }
  }
  @Module({ controllers: [LooseController] })
  class LooseModule {}

  @Controller('wrong')
  class WrongController {
    @Get()
    @Operation('deleteEverything')
    get() {
      return 'unknown operation';
    }
  }
  @Module({ controllers: [WrongController] })
  class WrongModule {}

  // W4-1: without a loader a conditional allow cell would pass every holder of the role; such a route must load the
  // object, or declare itself a filtered list (GET only).
  @Controller('unloaded')
  class UnloadedController {
    @Put(':id')
    @Operation('updateSample')
    update() {
      return 'forgot load';
    }
  }
  @Module({ controllers: [UnloadedController] })
  class UnloadedModule {}

  @Controller('filtered-detail')
  class FilteredDetailController {
    // filter: true on a detail route that never reads the conditions: they would be silently dropped (R2-4).
    @Get(':id')
    @Operation('listSamples', { filter: true })
    get() {
      return 'ignores the filter';
    }
  }
  @Module({ controllers: [FilteredDetailController] })
  class FilteredDetailModule {}

  @Controller('filtered-write')
  class FilteredWriteController {
    @Put(':id')
    @Operation('updateSample', { filter: true })
    update() {
      return 'filter on a write';
    }
  }
  @Module({ controllers: [FilteredWriteController] })
  class FilteredWriteModule {}

  // Bare @Public() outside the probe paths: an open route nobody listed (R23 made public routes explicit).
  @Controller('samples')
  class OpenController {
    @Get('open/probe')
    @Public()
    get() {
      return 'open';
    }
  }
  @Module({ controllers: [OpenController] })
  class OpenModule {}

  // The probe path, but not GET: still not a probe.
  @Controller('health')
  class ProbePostController {
    @Post()
    @Public()
    post() {
      return 'open write';
    }
  }
  @Module({ controllers: [ProbePostController] })
  class ProbePostModule {}

  @Controller('unlisted')
  class UnlistedController {
    @Get()
    @Public('listSamples')
    get() {
      return 'not in the public list';
    }
  }
  @Module({ controllers: [UnlistedController] })
  class UnlistedModule {}

  @Controller('both')
  class BothController {
    @Post()
    @Public('ingestSamples')
    @Operation('createSample')
    post() {
      return 'both';
    }
  }
  @Module({ controllers: [BothController] })
  class BothModule {}

  // F1 (DEVCR-V4): a listed public operation binds exactly its contract route (POST samples/ingest), once.
  @Controller('samples')
  class PublicWrongMethodController {
    @Get('ingest')
    @Public('ingestSamples')
    get() {
      return 'GET instead of POST';
    }
  }
  @Module({ controllers: [PublicWrongMethodController] })
  class PublicWrongMethodModule {}

  @Controller('samples')
  class PublicWrongPathController {
    @Delete(':id')
    @Public('ingestSamples')
    remove() {
      return 'a destructive route borrowing the public operation';
    }
  }
  @Module({ controllers: [PublicWrongPathController] })
  class PublicWrongPathModule {}

  @Controller('samples')
  class IngestAController {
    @Post('ingest')
    @Public('ingestSamples')
    a() {
      return 'first';
    }
  }
  @Controller('samples')
  class IngestBController {
    @Post('ingest')
    @Public('ingestSamples')
    b() {
      return 'second';
    }
  }
  @Module({ controllers: [IngestAController, IngestBController] })
  class PublicTwiceModule {}

  @Controller('samples')
  @Public('ingestSamples')
  class PublicClassController {
    @Post('ingest')
    ingest() {
      return 'every method of the class would be anonymous';
    }
  }
  @Module({ controllers: [PublicClassController] })
  class PublicClassModule {}

  // A bare @Public() with an array path: checked as "health/live", really GET /health and GET /live.
  @Controller()
  class ArrayProbeController {
    @Get(['health', 'live'])
    @Public()
    get() {
      return 'array';
    }
  }
  @Module({ controllers: [ArrayProbeController] })
  class ArrayProbeModule {}

  it.each([
    [
      'a bare @Public() outside the probe paths',
      OpenModule,
      /OpenController.get \(GET\): @Public\(\) without an operation is only for the probes/,
    ],
    [
      'a bare @Public() on a probe path but not GET',
      ProbePostModule,
      /ProbePostController.post \(POST\): @Public\(\) without an operation/,
    ],
    [
      '@Public on an operation missing from the matrix public list',
      UnlistedModule,
      /UnlistedController.get \(GET\): listSamples is not in the matrix public list/,
    ],
    [
      '@Public(op) on another method than the contract',
      PublicWrongMethodModule,
      /PublicWrongMethodController.get \(GET\): ingestSamples is POST samples\/ingest in the matrix public list, not GET samples\/ingest/,
    ],
    [
      '@Public(op) on another path than the contract',
      PublicWrongPathModule,
      /PublicWrongPathController.remove \(DELETE\): ingestSamples is POST samples\/ingest in the matrix public list, not DELETE samples\/:id/,
    ],
    ['one public operation on two routes', PublicTwiceModule, /ingestSamples is bound by 2 routes/],
    ['@Public(op) on a class', PublicClassModule, /PublicClassController: @Public\(op\) only on a method/],
    [
      'a bare @Public() with an array path',
      ArrayProbeModule,
      /ArrayProbeController.get \(GET\): a public route must have one path/,
    ],
    ['both @Public and @Operation', BothModule, /BothController.post \(POST\): both @Public and @Operation/],
    ['a conditional operation without load or filter', UnloadedModule, /updateSample has conditional cells.*add load/],
    ['filter on a non-GET route', FilteredWriteModule, /filter is only for GET list routes/],
    [
      'filter on a route that does not take @ListFilter()',
      FilteredDetailModule,
      /filter: true needs a @ListFilter\(\) parameter/,
    ],
    ['a route without @Operation or @Public', LooseModule, /LooseController.get \(GET\): no @Operation or @Public/],
    [
      'a route bound to an operation missing from the matrix',
      WrongModule,
      /deleteEverything is not in the permission matrix/,
    ],
  ])('refuses to start with %s', async (_, mod, message) => {
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({ config: testConfig(), matrix, logger: captureLogger().logger, keys: issuer.keys }),
        mod,
      ],
    }).compile();
    const bad = ref.createNestApplication({ logger: false });
    await expect(bad.init()).rejects.toThrow(message);
    await bad.close();
  });

  it('R2-2: if the startup check is bypassed, the guard still refuses a conditional decision without load or filter', async () => {
    const audit = captureLogger();
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({ config: testConfig(), matrix, logger: audit.logger, keys: issuer.keys }),
        UnloadedModule,
      ],
    })
      .overrideProvider(RouteCheck)
      .useValue({ onApplicationBootstrap: () => undefined, problems: () => [] })
      .compile();
    const bypassed = applyServiceKit(ref.createNestApplication({ logger: false }));
    await bypassed.init();
    const res = await request(bypassed.getHttpServer()).put('/unloaded/s-alice').set(as('dave')).send({});
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('NOT_PERMITTED');
    expect(audit.lines()).toContainEqual(
      expect.objectContaining({ 'event.dataset': 'mish.audit', 'event.outcome': 'denied', 'user.id': 'dave-sub' }),
    );
    await bypassed.close();
  });
});

describe('per-path body limit (public routes, T-B1-06)', () => {
  it('a smaller limit for one path refuses a larger body there with 413, other paths keep the default', async () => {
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({ config: testConfig(), matrix, logger: captureLogger().logger, keys: issuer.keys }),
        SampleModule,
      ],
    }).compile();
    const limited = applyServiceKit(ref.createNestApplication({ logger: false }), {
      bodyLimits: { '/samples/ingest': '1kb' },
    });
    await limited.init();
    const post = (path: string, size: number) =>
      request(limited.getHttpServer())
        .post(path)
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ big: 'x'.repeat(size) }));
    const big = await post('/samples/ingest', 2_000);
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ status: 413, title: 'Payload too large', code: 'REQUEST_INVALID' });
    expect((await post('/samples/ingest', 500)).status).toBe(201);
    // Elsewhere the default (100 kB) still applies: the raw route gets past the parser to the guard (401).
    expect((await post('/samples/s-alice/raw', 2_000)).status).toBe(401);
    await limited.close();
  });
});

describe('gated body limit: a larger body only for a verified role (T-B7-04, DEVCR-M2-5 MAJOR-1)', () => {
  it('a teacher may send 200 kB; anonymous and student 200 kB bodies are never read, the guard answers 401/403', async () => {
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({ config: testConfig(), matrix, logger: captureLogger().logger, keys: issuer.keys }),
        SampleModule,
      ],
    }).compile();
    const gated = applyServiceKit(ref.createNestApplication({ logger: false }), {
      bodyLimits: { '/samples': { limit: '1mb', roles: ['teacher'] } },
    });
    await gated.init();
    const body = JSON.stringify({ name: 'big', pad: 'x'.repeat(200_000) });
    const post = (headers: Record<string, string>, payload = body) =>
      request(gated.getHttpServer())
        .post('/samples')
        .set(headers)
        .set('Content-Type', 'application/json')
        .send(payload);
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const anon = await post({});
      const student = await post(as('bart'));
      expect([anon.status, anon.body.code]).toEqual([401, 'UNAUTHENTICATED']);
      expect([student.status, student.body.code]).toEqual([403, 'ROLE_REQUIRED']);
      expect(parse.mock.calls.some(([text]) => typeof text === 'string' && text.length > 100_000)).toBe(false);
    } finally {
      parse.mockRestore();
    }
    // The teacher's body is read with the larger limit (the default 100 kB would answer 413).
    expect((await post(as('alice'))).status).not.toBe(413);
    // Within the default limit nothing changes for anyone: malformed JSON from a student is still 403 (AUTH-021).
    expect((await post(as('bart'), '{bad')).status).toBe(403);
    expect((await post(as('alice'), '{bad')).status).toBe(400);
    // Chunked (no Content-Length) from an anonymous caller: still a body, so it is drained unread and the guard says
    // 401 (counting it as no body would hand it to the default parser: 413 before 401; DEVCR-M2-5 NIT-A, mutant R3).
    await gated.listen(0, '127.0.0.1');
    const { port } = gated.getHttpServer().address() as AddressInfo;
    const chunked = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          host: '127.0.0.1',
          port,
          method: 'POST',
          path: '/samples',
          headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked' },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on('error', reject);
      req.write('{"name":"big","pad":"');
      for (let i = 0; i < 4; i++) req.write('x'.repeat(100_000));
      req.end('"}');
    });
    expect(chunked).toBe(401);
    await gated.close();
  });
});

describe('gated body limit with its own problem for a body over the limit (CH-033, #234)', () => {
  it('CH-033: an admitted caller over the limit gets 413 with the path’s code and params, not REQUEST_INVALID', async () => {
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({ config: testConfig(), matrix, logger: captureLogger().logger, keys: issuer.keys }),
        SampleModule,
      ],
    }).compile();
    const gated = applyServiceKit(ref.createNestApplication({ logger: false }), {
      bodyLimits: {
        '/samples': {
          limit: '1kb',
          roles: ['teacher'],
          tooLarge: { code: 'CHAPTER_TOO_LARGE', params: { maxMegabytes: 2 } },
        },
      },
    });
    await gated.init();
    const post = (size: number) => async () =>
      request(gated.getHttpServer())
        .post('/samples')
        .set(as('alice'))
        .set('Content-Type', 'application/json')
        .send(JSON.stringify({ name: 'big', pad: 'x'.repeat(size) }));
    const big = await (await post(2_000))();
    expect(big.status).toBe(413);
    expect(big.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(big.body).toMatchObject({
      type: '/problems/chapter-too-large',
      title: 'Chapter too large',
      status: 413,
      code: 'CHAPTER_TOO_LARGE',
      params: { maxMegabytes: 2 },
    });
    expect((await (await post(100))()).status).not.toBe(413);
    await gated.close();
  });
});

describe('deferredJsonParser skips a body a gated path left unread (DEVCR-M2-5 NIT-B)', () => {
  /** A request whose stream is not finished, so only the explicit UNREAD_BODY check keeps the parser off it. */
  const unfinished = (body: unknown) =>
    Object.assign(Readable.from([Buffer.from('{"read":true}')]), {
      headers: { 'content-type': 'application/json', 'content-length': '13' },
      body,
    }) as unknown as Request;

  it('leaves UNREAD_BODY in place and does not read the stream; any other body is parsed as before', async () => {
    const run = (req: Request) =>
      new Promise<void>((resolve, reject) =>
        deferredJsonParser()(req, {} as Response, (e?: unknown) => (e === undefined ? resolve() : reject(e))),
      );
    const skipped = unfinished(UNREAD_BODY);
    await run(skipped);
    expect(skipped.body).toBe(UNREAD_BODY);
    const parsed = unfinished(undefined);
    await run(parsed);
    expect(parsed.body).toEqual({ read: true });
  });
});

describe('JWKS outage (W4-7)', () => {
  it('a token that cannot be checked because Keycloak is unreachable → 503 with Retry-After, not 401', async () => {
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({
          config: testConfig(),
          matrix,
          logger: captureLogger().logger,
          keys: remoteKeys({ jwksUri: 'http://127.0.0.1:9/certs', timeoutMs: 200 }),
        }),
        SampleModule,
      ],
    }).compile();
    const down = applyServiceKit(ref.createNestApplication({ logger: false }));
    await down.init();
    const res = await request(down.getHttpServer()).get('/samples/s-pub').set(as('bart'));
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('30');
    // Own code (W10): the UI tells an outage ("try again shortly") from an error in our code.
    expect(res.body).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE', title: 'Service unavailable' });
    // No token at all is still 401: the outage only matters when there is something to check.
    expect((await request(down.getHttpServer()).get('/samples/s-pub')).status).toBe(401);
    // The same before a 405: a wrong method with a token that cannot be checked is the outage, not 405 or 401.
    const method = await request(down.getHttpServer()).delete('/samples/s-pub').set(as('bart'));
    expect(method.status).toBe(503);
    expect(method.body.code).toBe('SERVICE_UNAVAILABLE');
    await down.close();
  });
});
