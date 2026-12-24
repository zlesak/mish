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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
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
  noteIdempotentWrite,
} from '../../src/idempotency/idempotency';
import { Collection, MongoNetworkError, type MongoClient } from 'mongodb';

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

  /** A write in a transaction that notes it on the key; `after` fails once it is committed. */
  @Post('stored')
  @Operation('createSample', { idempotency: 'required' })
  async stored(@Body() body: { name: string }): Promise<unknown> {
    const id = `order-${++this.writes.count}`;
    const session = this.mongo.startSession();
    try {
      await session.withTransaction(async () => {
        await this.mongo.db().collection('orders').insertOne({ name: body.name }, { session });
        await noteIdempotentWrite(session, { id });
      });
    } finally {
      await session.endSession();
    }
    if (this.writes.failNext) {
      this.writes.failNext = false;
      if (this.writes.delayMs > 0) await new Promise((r) => setTimeout(r, this.writes.delayMs));
      throw new MongoNetworkError('the answer of the commit was lost');
    }
    return { name: body.name };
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

async function orderApp(lockMs: number): Promise<INestApplication> {
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger: captureLogger().logger,
        keys: issuer.keys,
        idempotency: { waitMs: 1_000, lockMs, retryMs: 50 },
      }),
      OrdersModule,
    ],
  }).compile();
  const made = applyServiceKit(ref.createNestApplication({ logger: false }));
  await made.init();
  return made;
}

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await ensureIdempotencyIndexes(t.db);
  issuer = await createTestIssuer();
  app = await orderApp(300);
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

describe('a lost answer of the database (#737)', () => {
  const orders = () => t.db.collection('orders');
  const records = () => t.db.collection(IDEMPOTENCY_COLLECTION);
  const send = async (path: string, key: string) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${await issuer.token({ sub: 'alice', roles: ['teacher'] })}`)
      .set('Idempotency-Key', key)
      .send({ name: 'a' });
  /** One call of `method` with these arguments goes through and its answer is lost. */
  const loseAnswer = (method: 'insertOne' | 'updateOne' | 'deleteOne', matches: (args: unknown[]) => boolean) => {
    const real = Collection.prototype[method] as (...a: unknown[]) => Promise<unknown>;
    let lost = false;
    return vi.spyOn(Collection.prototype, method).mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (lost || this.collectionName !== IDEMPOTENCY_COLLECTION || !matches(args))
        return real.apply(this, args) as never;
      lost = true;
      if (method !== 'deleteOne') await real.apply(this, args);
      throw new MongoNetworkError('lost');
    });
  };
  afterEach(() => vi.restoreAllMocks());

  it('after the write committed: the repeat is 409 REQUEST_ALREADY_DONE and writes nothing', async () => {
    writes.failNext = true;
    expect((await send('/orders/stored', 'lost-commit-1')).status).toBe(503);
    const again = await send('/orders/stored', 'lost-commit-1');
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('REQUEST_ALREADY_DONE');
    // What was made is named, so that the client can read it.
    expect(again.body.params).toEqual({ id: 'order-1' });
    expect(await orders().countDocuments()).toBe(1);
  });

  it('only the person who made it is told: the same key of another user is that user’s own request', async () => {
    writes.failNext = true;
    await send('/orders/stored', 'lost-commit-2');
    const other = await request(app.getHttpServer())
      .post('/orders/stored')
      .set(await as('bob'))
      .set('Idempotency-Key', 'lost-commit-2')
      .send({ name: 'a' });
    expect([other.status, other.body]).toEqual([201, { name: 'a' }]);
  });

  it('a written key is let go at once, not when its lock runs out', async () => {
    writes.failNext = true;
    await send('/orders/stored', 'let-go-at-once');
    expect((await records().findOne({}))?.['lockedUntil']).toEqual(new Date(0));
  });

  it('a repeat that read the key before the write was noted does not take it over', async () => {
    writes.failNext = true;
    await send('/orders/stored', 'stale-read-1');
    const real = Collection.prototype.findOne as (...a: unknown[]) => Promise<Record<string, unknown> | null>;
    let stale = true;
    vi.spyOn(Collection.prototype, 'findOne').mockImplementation(async function (this: Collection, ...args: unknown[]) {
      const found = await real.apply(this, args);
      if (!stale || this.collectionName !== IDEMPOTENCY_COLLECTION) return found as never;
      stale = false;
      return { ...found, written: undefined } as never;
    });
    const again = await send('/orders/stored', 'stale-read-1');
    expect([again.status, again.body.code]).toEqual([409, 'REQUEST_ALREADY_DONE']);
    expect(await orders().countDocuments()).toBe(1);
  });

  it('a request whose key was taken over writes nothing and answers 503', async () => {
    const real = Collection.prototype.updateOne as (...a: unknown[]) => Promise<unknown>;
    vi.spyOn(Collection.prototype, 'updateOne').mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      // Before the note: another request holds the key.
      if ((args[1] as { $set?: { written?: boolean } }).$set?.written)
        await real.apply(this, [{}, { $set: { lockToken: 'another' } }]);
      return real.apply(this, args) as never;
    });
    const res = await send('/orders/stored', 'taken-over-1');
    expect([res.status, res.headers['retry-after']]).toEqual([503, '1']);
    expect(await orders().countDocuments()).toBe(0);
  });

  it('a heartbeat already on its way does not take a released key again', async () => {
    const slow = await orderApp(1_500);
    try {
      const real = Collection.prototype.updateOne as (...a: unknown[]) => Promise<unknown>;
      vi.spyOn(Collection.prototype, 'updateOne').mockImplementation(async function (
        this: Collection,
        ...args: unknown[]
      ) {
        const set = (args[1] as { $set?: { lockedUntil?: Date } }).$set;
        if (set?.lockedUntil && set.lockedUntil.getTime() > 0) await new Promise((r) => setTimeout(r, 300));
        return real.apply(this, args) as never;
      });
      const slowWrites = slow.get(Writes);
      slowWrites.failNext = true;
      // Ends while the first heartbeat (after lockMs / 3) is still being written.
      slowWrites.delayMs = 600;
      const post = async () =>
        request(slow.getHttpServer())
          .post('/orders/stored')
          .set(await as('alice'))
          .set('Idempotency-Key', 'late-heartbeat')
          .send({ name: 'a' });
      expect((await post()).status).toBe(503);
      await new Promise((r) => setTimeout(r, 400));
      expect((await records().findOne({}))?.['lockedUntil']).toEqual(new Date(0));
    } finally {
      await slow.close();
    }
  });

  it('the note "done" is not taken: the request still succeeds, and the repeat gets the same answer', async () => {
    loseAnswer('updateOne', ([, update]) => (update as { $set?: { state?: string } }).$set?.state === 'done');
    const first = await send('/orders/stored', 'lost-done-note');
    expect(first.status).toBe(201);
    const again = await send('/orders/stored', 'lost-done-note');
    expect([again.status, again.body]).toEqual([201, first.body]);
    expect(await orders().countDocuments()).toBe(1);
  });

  it('a key that could not be freed is freed once the database takes it', async () => {
    writes.failNext = true;
    loseAnswer('deleteOne', () => true);
    expect((await send('/orders', 'stuck-release')).status).toBe(500);
    await expect.poll(() => records().countDocuments()).toBe(0);
  });

  it('a key stored for a request that never ran (the answer of its insert lost) does not stay taken', async () => {
    loseAnswer('insertOne', () => true);
    expect((await send('/orders/stored', 'lost-reserve')).status).toBe(503);
    await expect.poll(() => records().countDocuments()).toBe(0);
    expect((await send('/orders/stored', 'lost-reserve')).status).toBe(201);
  });
});
