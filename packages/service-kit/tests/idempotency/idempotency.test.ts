import 'reflect-metadata';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Injectable,
  Module,
  Post,
  Res,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Response } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { parseMatrix } from '../../src/authz/matrix';
import { CurrentPrincipal, Operation } from '../../src/nest/decorators';
import { applyServiceKit, ServiceKitModule } from '../../src/nest/service-kit.module';
import { KIT_MONGO } from '../../src/nest/tokens';
import type { Principal } from '../../src/auth/principal';
import { ProblemException } from '../../src/result/problem';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '../../src/testing';
import { testDatabase, type TestDatabase } from '../../src/testing/mongo';
import {
  canonicalJson,
  ensureIdempotencyIndexes,
  fingerprint,
  IDEMPOTENCY_COLLECTION,
} from '../../src/idempotency/idempotency';
import type { MongoClient } from 'mongodb';

// OPS-006 over HTTP with a real Mongo (W7 Done: "a repeated POST with the same Idempotency-Key returns the same response
// without a second write").
const matrix = parseMatrix(fs.readFileSync(path.join(__dirname, '../authz/__fixtures__/sample-matrix.yaml'), 'utf8'));

@Injectable()
class Writes {
  count = 0;
  failNext = false;
  delayMs = 0;
}

@Controller('orders')
class OrdersController {
  constructor(
    private readonly writes: Writes,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
  ) {}

  @Post()
  @HttpCode(202)
  @Operation('createSample', { idempotency: 'required' })
  async create(
    @Body() body: { name: string },
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    if (this.writes.delayMs > 0) await new Promise((r) => setTimeout(r, this.writes.delayMs));
    if (this.writes.failNext) {
      this.writes.failNext = false;
      throw new ProblemException({ code: 'INTERNAL_ERROR' });
    }
    const n = ++this.writes.count;
    await this.mongo.db().collection('orders').insertOne({ n, name: body.name, by: principal.sub });
    res.setHeader('Location', `/operations/op-${n}`);
    res.setHeader('Retry-After', '2');
    return { id: `op-${n}`, name: body.name };
  }

  @Post('optional')
  @Operation('createSample', { idempotency: 'optional' })
  async createOptional(@Body() body: { name: string }): Promise<unknown> {
    const n = ++this.writes.count;
    return { n, name: body.name };
  }
}
@Module({ controllers: [OrdersController], providers: [Writes] })
class OrdersModule {}

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
let writes: Writes;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await ensureIdempotencyIndexes(t.db);
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger: captureLogger().logger,
        keys: issuer.keys,
        idempotency: { waitMs: 1_000, lockMs: 300 },
      }),
      OrdersModule,
    ],
  }).compile();
  app = applyServiceKit(ref.createNestApplication({ logger: false }));
  await app.init();
  writes = app.get(Writes);
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  writes.count = 0;
  writes.failNext = false;
  writes.delayMs = 0;
  await t.db.collection('orders').deleteMany({});
  await t.db.collection(IDEMPOTENCY_COLLECTION).deleteMany({});
});

const as = async (sub: string, roles = ['teacher']) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const post = async (key: string | undefined, body: unknown, sub = 'alice') => {
  const r = request(app.getHttpServer())
    .post('/orders')
    .set(await as(sub));
  if (key !== undefined) r.set('Idempotency-Key', key);
  return r.send(body as object);
};

describe('Idempotency-Key (OPS-006)', () => {
  it('a repeated POST with the same key returns the same response and writes once', async () => {
    const first = await post('key-0001-abcdef', { name: 'Brain' });
    expect(first.status).toBe(202);
    expect(first.headers['idempotent-replay']).toBeUndefined();
    const second = await post('key-0001-abcdef', { name: 'Brain' });
    expect(second.status).toBe(202);
    expect(second.body).toEqual(first.body);
    expect(second.headers['location']).toBe(first.headers['location']);
    expect(second.headers['retry-after']).toBe('2');
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(writes.count).toBe(1);
    expect(await t.db.collection('orders').countDocuments()).toBe(1);
  });

  it('the same body with keys in another order is the same request', async () => {
    await post('key-0002-abcdef', { name: 'Brain', extra: { a: 1, b: 2 } });
    const again = await post('key-0002-abcdef', { extra: { b: 2, a: 1 }, name: 'Brain' });
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(writes.count).toBe(1);
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: 2 }] })).toBe('{"a":[{"c":2,"d":1}],"b":1}');
  });

  it('the same key with a different body → 422 IDEMPOTENCY_KEY_MISMATCH, nothing written', async () => {
    await post('key-0003-abcdef', { name: 'Brain' });
    const res = await post('key-0003-abcdef', { name: 'Heart' });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_MISMATCH', type: '/problems/idempotency-key-mismatch' });
    expect(writes.count).toBe(1);
  });

  it('the key is scoped to the user: another user with the same key gets their own write (and not alice’s response)', async () => {
    const a = await post('key-0004-abcdef', { name: 'Brain' }, 'alice');
    const b = await post('key-0004-abcdef', { name: 'Brain' }, 'bob');
    expect(b.headers['idempotent-replay']).toBeUndefined();
    expect(b.body).not.toEqual(a.body);
    expect(writes.count).toBe(2);
  });

  it('required key missing → 400 REQUEST_INVALID; malformed key → 400; nothing written', async () => {
    const missing = await post(undefined, { name: 'Brain' });
    expect(missing.status).toBe(400);
    expect(missing.body.errors).toEqual([expect.objectContaining({ code: 'IDEMPOTENCY_KEY_REQUIRED' })]);
    const bad = await post('short', { name: 'Brain' });
    expect(bad.status).toBe(400);
    expect(bad.body.errors).toEqual([expect.objectContaining({ code: 'IDEMPOTENCY_KEY_INVALID' })]);
    expect(writes.count).toBe(0);
  });

  it('authorization comes first: a user without the role gets 403, and the key is not reserved', async () => {
    const res = await request(app.getHttpServer())
      .post('/orders')
      .set(await as('carol', ['student']))
      .set('Idempotency-Key', 'key-0005-abcdef')
      .send({ name: 'Brain' });
    expect(res.status).toBe(403);
    expect(await t.db.collection(IDEMPOTENCY_COLLECTION).countDocuments()).toBe(0);
  });

  it('a failed attempt frees the key: the retry with the same key runs again', async () => {
    writes.failNext = true;
    expect((await post('key-0006-abcdef', { name: 'Brain' })).status).toBe(500);
    // Freed at once, not left to expire: the retry does not wait for a lock.
    expect(await t.db.collection(IDEMPOTENCY_COLLECTION).countDocuments()).toBe(0);
    const retry = await post('key-0006-abcdef', { name: 'Brain' });
    expect(retry.status).toBe(202);
    expect(retry.headers['idempotent-replay']).toBeUndefined();
    expect(writes.count).toBe(1);
  });

  it('a concurrent duplicate (double click) waits for the first and gets the same response; one write', async () => {
    writes.delayMs = 150;
    const [a, b] = await Promise.all([
      post('key-0007-abcdef', { name: 'Brain' }),
      post('key-0007-abcdef', { name: 'Brain' }),
    ]);
    expect([a.status, b.status]).toEqual([202, 202]);
    expect(a.body).toEqual(b.body);
    expect(writes.count).toBe(1);
  });

  it('a key held by a request that died is taken over after its lock', async () => {
    await t.db.collection(IDEMPOTENCY_COLLECTION).insertOne({
      _id: createHash('sha256').update('alice\nkey-0008-abcdef').digest('hex') as never,
      userId: 'alice',
      operationId: 'createSample',
      fingerprint: fingerprint('createSample', { params: {}, query: {} }, { name: 'Brain' }),
      state: 'pending',
      lockedUntil: new Date(Date.now() - 1),
      createdAt: new Date(),
    });
    const res = await post('key-0008-abcdef', { name: 'Brain' });
    expect(res.status).toBe(202);
    expect(writes.count).toBe(1);
  });

  it('optional key: without it every POST writes, with it the replay applies', async () => {
    const http = request(app.getHttpServer());
    await http
      .post('/orders/optional')
      .set(await as('alice'))
      .send({ name: 'a' });
    await http
      .post('/orders/optional')
      .set(await as('alice'))
      .send({ name: 'a' });
    expect(writes.count).toBe(2);
    const k1 = await http
      .post('/orders/optional')
      .set(await as('alice'))
      .set('Idempotency-Key', 'key-0009-abcdef')
      .send({ name: 'a' });
    const k2 = await http
      .post('/orders/optional')
      .set(await as('alice'))
      .set('Idempotency-Key', 'key-0009-abcdef')
      .send({ name: 'a' });
    expect(k1.status).toBe(201);
    expect(k2.status).toBe(201);
    expect(k2.body).toEqual(k1.body);
    expect(writes.count).toBe(3);
  });

  it('records expire after 24 h (TTL index)', async () => {
    const indexes = await t.db.collection(IDEMPOTENCY_COLLECTION).indexes();
    expect(indexes).toContainEqual(expect.objectContaining({ key: { createdAt: 1 }, expireAfterSeconds: 86_400 }));
  });

  it('P-I1: a live request slower than lockMs keeps its key (heartbeat): the retry waits and replays, one write (DEVCR m2)', async () => {
    writes.delayMs = 700; // lockMs is 300 here
    const first = post('key-0010-abcdef', { name: 'Brain' });
    await new Promise((r) => setTimeout(r, 400));
    writes.delayMs = 0;
    const second = await post('key-0010-abcdef', { name: 'Brain' });
    const a = await first;
    expect([a.status, second.status]).toEqual([202, 202]);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.body).toEqual(a.body);
    expect(writes.count).toBe(1);
  });

  it('the query string is part of the request: same key and body with another query → 422', async () => {
    await request(app.getHttpServer())
      .post('/orders?x=1')
      .set(await as('alice'))
      .set('Idempotency-Key', 'key-0011-abcdef')
      .send({ name: 'Brain' });
    const other = await request(app.getHttpServer())
      .post('/orders?x=2')
      .set(await as('alice'))
      .set('Idempotency-Key', 'key-0011-abcdef')
      .send({ name: 'Brain' });
    expect(other.status).toBe(422);
  });
});
