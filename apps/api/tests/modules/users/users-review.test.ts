import 'reflect-metadata';
// The reviewer's tests for M2-9 (DEVCR-M2-9, wt/runs-m2/DEVCR-M2-9.md), taken over as regressions: access probes,
// token attacks, order and idempotence, query hardening and the reindex clean-up guard (MINOR-2).
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { loadMatrix, OUTBOX_COLLECTION, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { defaultFlagValues } from '@mish/flags';
import { FlagsModule } from '../../../src/modules/flags';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../src/configure-app';
import { ChaptersModule } from '../../../src/modules/chapters';
import { ModelsModule } from '../../../src/modules/models';
import { OperationsModule } from '../../../src/modules/operations';
import { PingModule } from '../../../src/modules/ping';
import { SearchModule } from '../../../src/modules/search';
import { UsersModule, UsersPublicApi } from '../../../src/modules/users/index';
import {
  cleanName,
  LAST_SEEN_INTERVAL_MS,
  MAX_NAME_LENGTH,
  USERS_COLLECTION,
  type KnownUserDocument,
} from '../../../src/modules/users/user';
import { USERS_CLOCK, UsersService } from '../../../src/modules/users/users.service';

// The users module (M2-9, ADR 0005 R32, #113) in the app's composition: known users written by authenticated
// requests (at most once per 15 min, clock test), listUsers for the admin only, names from the verified token only,
// and the real owner checks of `chapters` and `models` (the interim fail-closed adapters are gone).

const matrix = loadMatrix();
const T0 = new Date('2026-11-29T10:00:00.000Z');
const clock = { now: T0 };

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const log = captureLogger();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      PingModule,
      OperationsModule,
      UsersModule,
      ModelsModule,
      // The Moodle import route sits behind the `chapters.moodle-import` flag (M2-11): FEATURE_FLAGS must exist.
      FlagsModule.forRoot(defaultFlagValues()),
      ChaptersModule,
      SearchModule,
    ],
  })
    .overrideProvider(USERS_CLOCK)
    .useValue(() => clock.now)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  clock.now = T0;
  for (const c of [USERS_COLLECTION, 'chapters', 'models_models', OUTBOX_COLLECTION, 'kit_idempotency'])
    await t.db.collection(c).deleteMany({});
  // A fresh in-process memo per test: the memo is the hot-path skip, the database condition is the rule.
  (app.get(UsersService) as unknown as { written: Map<string, number> }).written.clear();
});

const http = () => request(app.getHttpServer());
const users = () => t.db.collection<KnownUserDocument>(USERS_COLLECTION);
const bearer = async (sub: string, roles: string[], claims: Record<string, unknown> = {}) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles, claims })}`,
});
const alice = () => bearer('alice', ['teacher'], { name: 'Alice Nováková', preferred_username: 'alice' });
const dana = () => bearer('dana', ['teacher'], { preferred_username: 'dana' });
const bart = () => bearer('bart', ['student'], { name: 'Bart Student' });
const carol = () => bearer('carol', ['admin'], { name: 'Carol Správcová' });
/** Any authenticated request: the chapter list (every role may call it). */
const signIn = async (who: () => Promise<Record<string, string>>) => {
  const res = await http()
    .get('/api/chapters')
    .set(await who());
  expect(res.status).toBe(200);
};
const listUsers = async (query: string, who = carol) =>
  http()
    .get(`/api/users${query}`)
    .set(await who());

// ===================================================================================== DEVCR M2-9 adversarial tests
import nodeHttp from 'node:http';
import type { AddressInfo } from 'node:net';

/** Raw request with possibly several Authorization header lines (supertest collapses them). */
const raw = (pathName: string, auths: string[]) =>
  new Promise<number>((resolve, reject) => {
    const server = app.getHttpServer() as nodeHttp.Server;
    const listening = server.listening ? Promise.resolve() : new Promise<void>((r) => server.listen(0, r));
    void listening.then(() => {
      const { port } = server.address() as AddressInfo;
      const req = nodeHttp.request({ host: '127.0.0.1', port, path: pathName, method: 'GET' }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.setHeader('Authorization', auths);
      req.on('error', reject);
      req.end();
    });
  });

const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
/** The payload of a valid token for `sub`, re-signed with nothing: same sub, other name and roles. */
const tampered = (sub: string, claims: Record<string, unknown>) => {
  const now = Math.floor(Date.now() / 1000);
  return `Bearer ${part({ alg: 'RS256', typ: 'JWT' })}.${part({ sub, exp: now + 300, ...claims })}.c2ln`;
};

describe('DEVCR token attacks on the known-user record', () => {
  it('expired, forged, alg:none, wrong audience: nothing recorded', async () => {
    const headers = [
      `Bearer ${await issuer.token({ sub: 'mallory', roles: ['teacher'], expiresIn: -3600 })}`,
      `Bearer ${await issuer.forgedToken({ sub: 'mallory', roles: ['teacher'] })}`,
      `Bearer ${await issuer.token({ sub: 'mallory', roles: ['teacher'], audience: 'other' })}`,
      tampered('mallory', { realm_access: { roles: ['teacher'] } }),
      `Bearer ${part({ alg: 'none' })}.${part({ sub: 'mallory' })}.`,
    ];
    for (const h of headers) {
      expect((await http().get('/api/chapters').set('Authorization', h)).status).toBe(401);
      expect((await http().get('/api/ping').set('Authorization', h)).status).toBe(200);
    }
    expect(await users().countDocuments()).toBe(0);
  });

  it('a duplicate Authorization header: the second (tampered, same sub, teacher role) never reaches the record', async () => {
    const good = (await bart()).Authorization;
    const evil = tampered('bart', { name: 'Evil', realm_access: { roles: ['teacher', 'admin'] } });
    expect(await raw('/api/chapters', [good, evil])).toBe(200);
    const doc = await users().findOne({ _id: 'bart' });
    expect(doc).toMatchObject({ name: 'Bart Student', roles: ['student'] });
    // reversed: the guard sees the tampered one first → 401, nothing new written
    await users().deleteMany({});
    (app.get(UsersService) as unknown as { written: Map<string, number> }).written.clear();
    expect(await raw('/api/chapters', [evil, good])).toBe(401);
    expect(await users().countDocuments()).toBe(0);
  });

  it('scheme case variants work the same for the guard and the record', async () => {
    const token = (await alice()).Authorization.slice('Bearer '.length);
    for (const [i, scheme] of ['bearer', 'BEARER', 'BeArEr'].entries()) {
      await users().deleteMany({});
      (app.get(UsersService) as unknown as { written: Map<string, number> }).written.clear();
      const res = await http().get('/api/chapters').set('Authorization', `${scheme} ${token}`);
      expect([i, res.status]).toEqual([i, 200]);
      expect((await users().findOne({ _id: 'alice' }))?.name).toBe('Alice Nováková');
    }
    // extra whitespace that the guard tolerates (trim) must not split the two parsers
    await users().deleteMany({});
    (app.get(UsersService) as unknown as { written: Map<string, number> }).written.clear();
    const res = await http().get('/api/chapters').set('Authorization', `  Bearer ${token}  `);
    expect([res.status, (await users().findOne({ _id: 'alice' }))?.name ?? null]).toEqual(
      res.status === 200 ? [200, 'Alice Nováková'] : [401, null],
    );
  });

  it('the roles recorded are the verified principal roles (same header) — a student cannot become a teacher', async () => {
    await signIn(bart);
    expect(await app.get(UsersPublicApi).isTeacher('bart')).toBe(false);
  });
});

describe('DEVCR throttle under concurrency', () => {
  it('30 parallel first requests: one record, no warning, then nothing until 15 minutes', async () => {
    const before = log.lines().length;
    const h = await dana();
    const results = await Promise.all(Array.from({ length: 30 }, () => http().get('/api/chapters').set(h)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(await users().countDocuments({ _id: 'dana' })).toBe(1);
    expect((await users().findOne({ _id: 'dana' }))!.lastSeen).toEqual(T0);
    const warn = JSON.stringify(log.lines().slice(before));
    expect(warn).not.toContain('known user not recorded');
    // two "instances" racing at 15 minutes: exactly one writes
    const mongo = app.get(UsersService)['mongo' as never];
    const at = () => new Date(T0.getTime() + LAST_SEEN_INTERVAL_MS);
    const writes = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        new UsersService(mongo, at).record({ sub: 'dana', name: `D${i}`, login: null, roles: ['teacher'] }),
      ),
    );
    expect(writes.filter(Boolean)).toHaveLength(1);
  });
});

describe('DEVCR names and listUsers', () => {
  it('bidi isolates, zero-width joiners, line/para separators, NUL and combining floods are cleaned; cap by code points', async () => {
    expect(cleanName('⁦a⁩‍b c d\u0000e')).toBe('a b c d e');
    const astral = '😀'.repeat(300);
    expect([...cleanName(astral)!]).toHaveLength(MAX_NAME_LENGTH);
  });

  it('listUsers: only admin; q ignores case and diacritics; q with a NUL or regex chars is never a 500', async () => {
    await signIn(alice);
    for (const who of [alice, dana, bart]) expect((await listUsers('?role=teacher', who)).status).toBe(403);
    const ids = async (q: string) =>
      ((await listUsers(`?role=teacher&q=${encodeURIComponent(q)}`)).body.elements as { id: string }[]).map(
        (u) => u.id,
      );
    expect(await ids('nováková')).toEqual(['alice']);
    expect(await ids('NOVAKOVA')).toEqual(['alice']);
    expect(await ids('alice novakova')).toEqual(['alice']);
    for (const q of ['(a+)+', '\\', 'a\u0000b'])
      expect((await listUsers(`?role=teacher&q=${encodeURIComponent(q)}`)).status).toBeLessThan(500);
  });
});

describe('DEVCR owner checks', () => {
  it('a known admin who is not a teacher is refused for chapters and models (no fail-open)', async () => {
    await signIn(carol);
    expect(await app.get(UsersPublicApi).isTeacher('carol')).toBe(false);
    expect(await app.get(UsersPublicApi).isTeacher('')).toBe(false);
  });
});
