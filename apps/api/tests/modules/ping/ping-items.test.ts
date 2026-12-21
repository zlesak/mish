import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyServiceKit, cellCases, parseMatrix, ServiceKitModule, type CellCase } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { PingItemStore, type PingItem } from '../../../src/modules/ping/ping-items';
import { PingModule } from '../../../src/modules/ping/ping.module';

// Generated permission tests over HTTP (docs/security/README.md "Testy"): one test per case per matrix cell of the
// sample operations, through the real guard, loader, filter and audit. The same generator runs over the real matrix
// in @mish/service-kit (tests/authz/cells.test.ts).
const matrix = parseMatrix(fs.readFileSync(path.join(__dirname, 'ping-matrix.fixture.yaml'), 'utf8'));
const complementary = [['published', 'draft']] as const;

let app: INestApplication;
let issuer: TestIssuer;
let store: PingItemStore;
let log: ReturnType<typeof captureLogger>;

beforeAll(async () => {
  issuer = await createTestIssuer();
  log = captureLogger();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({ config: testConfig(), matrix, logger: log.logger, keys: issuer.keys }),
      PingModule.withSampleItems(),
    ],
  }).compile();
  app = applyServiceKit(ref.createNestApplication({ logger: false }));
  app.setGlobalPrefix('api');
  await app.init();
  store = app.get(PingItemStore);
});
afterAll(() => app.close());
beforeEach(() => store.items.clear());

const http = () => request(app.getHttpServer());

/** Seeds item "it-1" with the case's facts and calls the case's operation as a user holding only the case's role. */
async function call(c: CellCase) {
  const sub = `${c.role}-sub`;
  const facts = c.resource(sub);
  const item: PingItem = {
    id: 'it-1',
    name: 'Brain',
    ownerId: facts.ownerId ?? null,
    state: facts.conditions?.['published'] === true ? 'published' : 'draft',
  };
  // The fixture's resource must be one the loader produces; otherwise the case would test something else.
  expect({ published: item.state === 'published', draft: item.state === 'draft' }).toEqual(
    Object.fromEntries(Object.entries(facts.conditions ?? {}).filter(([k]) => k === 'published' || k === 'draft')),
  );
  store.items.set(item.id, item);
  const auth = { Authorization: `Bearer ${await issuer.token({ sub, roles: [c.role] })}` };
  switch (c.operationId) {
    case 'getPingItem':
      return http().get('/api/ping/items/it-1').set(auth);
    case 'createPingItem':
      return http().post('/api/ping/items').set(auth).send({ name: 'New' });
    case 'updatePingItem':
      return http().put('/api/ping/items/it-1').set(auth).send({ name: 'Renamed' });
    case 'reviewPingItem':
      return http().post('/api/ping/items/it-1/review').set(auth);
    default:
      throw new Error(`no request for ${c.operationId}`);
  }
}

const operations = ['getPingItem', 'createPingItem', 'updatePingItem', 'reviewPingItem'];
const cases = operations.flatMap((op) => cellCases(matrix, op, { complementary }));

describe('ping items: every matrix cell over HTTP (generated)', () => {
  it.each(cases.filter((c) => c.shadowedBy === undefined).map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const auditBefore = log.lines().filter((l) => l['event.dataset'] === 'mish.audit').length;
    const res = await call(c);
    if (c.expected.allowed) {
      expect(res.status).toBeLessThan(300);
      return;
    }
    expect(res.status).toBe(c.expected.status);
    expect(res.body.code).toEqual(
      c.expected.status === 404 ? 'NOT_FOUND' : expect.stringMatching(/^(ROLE_REQUIRED|NOT_PERMITTED)$/),
    );
    // AUTH-011: a refused call changes nothing; AUD-005: it leaves a "denied" audit record.
    expect(store.items.get('it-1')?.name).toBe('Brain');
    expect([...store.items.keys()]).toEqual(['it-1']);
    const audit = log
      .lines()
      .filter((l) => l['event.dataset'] === 'mish.audit')
      .slice(auditBefore);
    expect(audit).toEqual([expect.objectContaining({ 'event.outcome': 'denied', 'user.id': `${c.role}-sub` })]);
  });

  // Not observable through the operation: another action of it allows the caller anyway (e.g. admin reads a published
  // item through read-published even when the read-draft cell does not apply). Listed so they are visible, not lost.
  it.skip.each(
    cases.filter((c) => c.shadowedBy !== undefined).map((c) => [`${c.name} (shadowed by ${c.shadowedBy})`] as const),
  )('%s', () => undefined);

  it.each(operations)('anonymous (no token) gets 401 for %s (AUTH-017)', async (op) => {
    store.items.set('it-1', { id: 'it-1', name: 'Brain', ownerId: 'x', state: 'published' });
    const res = await (op === 'getPingItem'
      ? http().get('/api/ping/items/it-1')
      : op === 'createPingItem'
        ? http().post('/api/ping/items').send({ name: 'x' })
        : op === 'updatePingItem'
          ? http().put('/api/ping/items/it-1').send({ name: 'x' })
          : http().post('/api/ping/items/it-1/review'));
    expect(res.status).toBe(401);
  });

  it('covers every cell of the fixture; shadowed cases are named, not silently dropped', () => {
    const cells = [...matrix.actions.values()].reduce((n, a) => n + Object.keys(a.cells).length, 0);
    const covered = new Set(cases.map((c) => `${c.action}/${c.role}`));
    expect(covered.size).toBe(matrix.actions.size * 3);
    expect(cells).toBe(13);
  });
});
