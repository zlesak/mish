import 'reflect-metadata';
// The reviewer's tests for M2-9 (DEVCR-M2-9, wt/runs-m2/DEVCR-M2-9.md), taken over as regressions: access probes,
// token attacks, order and idempotence, query hardening and the reindex clean-up guard (MINOR-2).
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  CONSUMED_COLLECTION,
  JOBS_COLLECTION,
  KIT_MONGO,
  loadMatrix,
  OUTBOX_COLLECTION,
  OutboxRelay,
  QueueWorker,
  ServiceKitModule,
  type EventEnvelope,
} from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { defaultFlagValues } from '@mish/flags';
import { FlagsModule } from '../../../src/modules/flags';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../src/configure-app';
import { ChaptersModule, ChaptersPublicApi } from '../../../src/modules/chapters';
import { ModelsPublicApi, type PublishedModelRef } from '../../../src/modules/models';
import { OperationsModule } from '../../../src/modules/operations';
import { UsersModule } from '../../../src/modules/users';
import { SearchModule } from '../../../src/modules/search/index';
import {
  SEARCH_CHAPTERS_COLLECTION,
  SEARCH_STATE_COLLECTION,
  type SearchEntryDocument,
} from '../../../src/modules/search/search-entry';
import { SearchConsumer } from '../../../src/modules/search/search.consumer';

// Same composition as search.test.ts (the real chapters module, relay and worker driven by the test).

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();

const fakeModels: ModelsPublicApi = {
  getModelForQuiz: async () => null,
  getPublishedModels: async (ids) =>
    [...new Set(ids)].filter((id) => id === 'm-1').map((id): PublishedModelRef => ({ id, name: 'Lebka', version: 1 })),
  getAreas: async (id) => (id === 'm-1' ? {} : null),
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async (ids) => new Map(ids.filter((id) => id === 'm-1').map((id) => [id, 'Lebka'] as const)),
};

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
      OperationsModule,
      UsersModule,
      // The Moodle import route sits behind the `chapters.moodle-import` flag (M2-11): FEATURE_FLAGS must exist.
      FlagsModule.forRoot(defaultFlagValues()),
      ChaptersModule,
      SearchModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModels)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  for (const c of [
    'chapters',
    'operations',
    SEARCH_CHAPTERS_COLLECTION,
    SEARCH_STATE_COLLECTION,
    OUTBOX_COLLECTION,
    CONSUMED_COLLECTION,
    JOBS_COLLECTION,
    'kit_idempotency',
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const bearer = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const alice = () => bearer('alice', ['teacher']);
const bart = () => bearer('bart', ['student']);
const carol = () => bearer('carol', ['admin']);
const index = () => t.db.collection<SearchEntryDocument>(SEARCH_CHAPTERS_COLLECTION);
/** Delivers every due event (the relay as the app runs it, without its polling loop). */
const deliver = () => app.get(OutboxRelay).drain();

const para = (text: string, id = 'p1') => ({ id, type: 'paragraph', data: { text } });
async function createChapter(name: string, ...texts: string[]): Promise<string> {
  const res = await http()
    .post('/api/chapters')
    .set(await alice())
    .send({
      name,
      description: null,
      content: { blocks: texts.map((text, i) => para(text, `p${i}`)) },
      mainModelId: 'm-1',
      subchapterModels: [],
    });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
async function publish(id: string, version = 1) {
  const res = await http()
    .post(`/api/chapters/${id}/publish`)
    .set(await alice())
    .send({ version, access: { audience: 'all-authenticated' } });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}
/** searchChapters → ids. */
const found = async (q: string, who = alice): Promise<string[]> => {
  const res = await http()
    .get('/api/search/chapters')
    .query({ q })
    .set(await who());
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body as { id: string }[]).map((c) => c.id);
};

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'chapter.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}

// ===================================================================================== DEVCR M2-9 adversarial tests

const chapters = () => t.db.collection('chapters');
const page = async (qs: string, who = bart) => {
  const res = await http()
    .get(`/api/chapters?${qs}`)
    .set(await who());
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { total: number; elements: { id: string }[] };
};
const consumer = () => app.get(SearchConsumer);
const env = (type: string, chapterId: string, version: number): EventEnvelope =>
  ({
    eventId: `e-${type}-${chapterId}-${version}`,
    type,
    version: 1,
    data: { chapterId, name: 'K', state: 'published', ownerId: null, modelIds: [], version },
  }) as unknown as EventEnvelope;
const handle = async (e: EventEnvelope) => {
  const client = app.get<MongoClient>(KIT_MONGO);
  const s = client.startSession();
  try {
    await s.withTransaction(() => consumer().handle(e, s));
  } finally {
    await s.endSession();
  }
};

describe('DEVCR access: a student cannot find, count or infer hidden chapters', () => {
  it('draft, ungranted, expired-grant and not-yet-valid grant: nothing in either path, total 0, with every filter combo', async () => {
    const draft = await createChapter('Koncept', 'zirafa tajemstvi');
    const ungranted = await createChapter('Bez', 'zirafa tajemstvi');
    await publish(ungranted);
    await chapters().updateOne({ _id: ungranted as never }, { $set: { accessGrants: [] } });
    const expired = await createChapter('Prosle', 'zirafa tajemstvi');
    await publish(expired);
    await chapters().updateOne(
      { _id: expired as never },
      { $set: { 'accessGrants.0.validTo': new Date(Date.now() - 1000) } },
    );
    const future = await createChapter('Budouci', 'zirafa tajemstvi');
    await publish(future);
    await chapters().updateOne(
      { _id: future as never },
      { $set: { 'accessGrants.0.validFrom': new Date(Date.now() + 3600_000) } },
    );
    const visible = await createChapter('Verejna', 'nic');
    await publish(visible);
    await deliver();
    // the index matches all four hidden chapters
    expect(await index().countDocuments({ text: /zirafa/ })).toBe(4);
    expect(await found('zirafa', bart)).toEqual([]);
    expect(await found('zirafa tajemstvi', bart)).toEqual([]);
    for (const qs of [
      'searchText=zirafa',
      'searchText=zirafa&state=draft',
      'searchText=zirafa&ownerId=alice',
      'searchText=zirafa&creatorId=alice',
      'searchText=zirafa&page=1&size=1',
      'searchText=zirafa&name=Koncept',
      'searchText=Koncept',
      'name=Koncept',
      'searchText=zirafa&sortBy=updated',
    ]) {
      const p = await page(qs);
      expect([qs, p.total, p.elements]).toEqual([qs, 0, []]);
    }
    // a teacher (R35) still sees them all, so the index has them
    expect((await found('zirafa', alice)).sort()).toEqual([draft, ungranted, expired, future].sort());
  });

  it('the window after unpublish / grant removal: access is decided at query time, not by the (stale) index', async () => {
    const id = await createChapter('Okno', 'pelikan');
    await publish(id);
    await deliver();
    expect(await found('pelikan', bart)).toEqual([id]);
    const un = await http()
      .post(`/api/chapters/${id}/unpublish`)
      .set(await alice())
      .send({ version: 2 });
    expect(un.status, JSON.stringify(un.body)).toBe(200);
    // no delivery: the index still has the old entry
    expect(await found('pelikan', bart)).toEqual([]);
    expect((await page('searchText=pelikan')).total).toBe(0);
  });

  it('a q mixing a visible chapter name and hidden content words does not combine entries across chapters', async () => {
    const visible = await createChapter('Verejna', 'obecne');
    await publish(visible);
    await createChapter('Koncept', 'skryte');
    await deliver();
    expect(await found('verejna skryte', bart)).toEqual([]);
    expect((await page('searchText=verejna%20skryte')).total).toBe(0);
  });
});

describe('DEVCR consumer order and idempotence (direct)', () => {
  it('an older ChapterUpdated after a newer one, and an update after delete, change nothing', async () => {
    const id = await createChapter('Poradi', 'prvni');
    await deliver();
    await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        name: 'Poradi',
        description: null,
        version: 1,
        content: { blocks: [para('druhy')] },
        mainModelId: 'm-1',
        subchapterModels: [],
      });
    await deliver();
    const before = await index().findOne({ _id: id });
    expect(before!.text).toContain('druhy');
    await handle(env('ChapterUpdated', id, 1));
    await handle(env('ChapterCreated', id, 1));
    expect(await index().findOne({ _id: id })).toEqual(before);
    await handle(env('ChapterDeleted', id, 3));
    await handle(env('ChapterUpdated', id, 2));
    const after = await index().findOne({ _id: id });
    expect(after!.deleted).toBe(true);
    expect(after!.version).toBe(3);
    expect(after!.expireAt!.getTime() - after!.indexedAt.getTime()).toBe(7 * 24 * 3600_000);
    // double delivery of the delete keeps one tombstone, same version
    await handle(env('ChapterDeleted', id, 3));
    expect((await index().findOne({ _id: id }))!.version).toBe(3);
  });

  it('a reindex never resurrects a tombstoned chapter that still exists in primary data at an older version', async () => {
    const id = await createChapter('Hrob', 'kostlivec');
    await deliver();
    // the ChapterDeleted overtook (tombstone v2) while the chapter row is still there at v1
    await handle(env('ChapterDeleted', id, 2));
    const res = await http()
      .post('/api/search/reindex')
      .set(await carol())
      .set('Idempotency-Key', 'devcr-reindex-key-1');
    expect(res.status).toBe(202);
    await app.get(QueueWorker).drain();
    expect(await found('kostlivec')).toEqual([]);
  });
});

describe('DEVCR query hardening', () => {
  it('regex metacharacters, a NUL byte, a backtracking pattern and many words: 200 or 400, never 500', async () => {
    await createChapter('Retezec', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
    await deliver();
    for (const q of ['(a+)+$', '\\', '[', '.*', '$where', '{"$gt":""}', 'a '.repeat(250).trim(), 'a\u0000b']) {
      const r1 = await http()
        .get('/api/search/chapters')
        .query({ q })
        .set(await bart());
      const r2 = await http()
        .get('/api/chapters')
        .query({ searchText: q.slice(0, 200) })
        .set(await bart());
      expect([JSON.stringify(q), r1.status < 500, r2.status < 500]).toEqual([JSON.stringify(q), true, true]);
    }
    const arr = await http()
      .get('/api/search/chapters?q=a&q=b')
      .set(await bart());
    expect(arr.status).toBe(400);
    const obj = await http()
      .get('/api/search/chapters?q[$ne]=x')
      .set(await bart());
    expect(obj.status).toBe(400);
  });
});

describe('DEVCR reindex clean-up keeps entries the consumer wrote during the rebuild', () => {
  it('a chapter created (and indexed by the consumer) while the reindex runs is still found afterwards', async () => {
    await createChapter('Stara', 'puvodni');
    await deliver();
    const api = app.get(ChaptersPublicApi);
    const original = api.iterateChaptersForIndex.bind(api);
    let created = '';
    vi.spyOn(api, 'iterateChaptersForIndex').mockImplementation(async function* () {
      for await (const c of original()) {
        yield c;
        if (created === '') {
          // after the cursor passed: a new chapter is saved and the consumer indexes it
          created = await createChapter('Nova', 'nosorozec');
          await deliver();
        }
      }
    } as never);
    const res = await http()
      .post('/api/search/reindex')
      .set(await carol())
      .set('Idempotency-Key', 'devcr-reindex-key-2');
    expect(res.status).toBe(202);
    await app.get(QueueWorker).drain();
    expect(await found('nosorozec')).toEqual([created]);
  });
});
