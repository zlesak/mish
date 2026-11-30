import 'reflect-metadata';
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
  cellCases,
  CONSUMED_COLLECTION,
  JOBS_COLLECTION,
  KIT_MONGO,
  loadMatrix,
  OUTBOX_COLLECTION,
  OutboxRelay,
  QueueWorker,
  requiredRoles,
  ServiceKitModule,
  type CellCase,
  type EventEnvelope,
  type OutboxDocument,
} from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { defaultFlagValues } from '@mish/flags';
import { FlagsModule } from '../flags';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../configure-app';
import { runMigrations } from '../../migrations/run-migrations';
import { ChaptersModule, ChaptersPublicApi, type ChapterForIndex } from '../chapters';
import { ModelsPublicApi, type PublishedModelRef } from '../models';
import { OperationsModule } from '../operations';
import { UsersModule } from '../users';
import { SearchModule } from './index';
import {
  applyEntry,
  indexText,
  liveEntry,
  SEARCH_CHAPTERS_COLLECTION,
  SEARCH_STATE_COLLECTION,
  tombstone,
  type SearchEntryDocument,
} from './search-entry';
import { SearchConsumer } from './search.consumer';

// The search module (M2-9, ADR 0005 R26, #24, #74) on a Testcontainers replica set, composed as in the app: the real
// chapters module writes chapters and their events, the relay and the job worker are driven by the test (no timing),
// and both search paths — searchChapters and listChapters?searchText — are checked for the SRC rules and access.

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();

const fakeModels: ModelsPublicApi = {
  getModelForQuiz: async () => null,
  getPublishedModels: async (ids) =>
    [...new Set(ids)].filter((id) => id === 'm-1').map((id): PublishedModelRef => ({ id, name: 'Lebka', version: 1 })),
  getAreas: async (id) => (id === 'm-1' ? {} : null),
  findModelIdsByName: async () => [],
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
const outbox = () => t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);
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
    .send({ version });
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
/** listChapters?searchText → ids (sorted by name). */
const listed = async (searchText: string, who = alice): Promise<string[]> => {
  const res = await http()
    .get('/api/chapters')
    .query({ searchText, sortBy: 'name', size: 100 })
    .set(await who());
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return (res.body.elements as { id: string }[]).map((c) => c.id);
};
const indexSnapshot = async () => (await index().find().sort({ _id: 1 }).toArray()).map((d) => ({ ...d }));

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'chapter.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}

// ------------------------------------------------------------------------------------------------------ SRC rules

describe('the SRC rules of search, through both paths (searchChapters and listChapters?searchText)', () => {
  it('SRC-001: "explorativni anatomie" finds only the chapter with both words (a conjunction, not any word)', async () => {
    const both = await createChapter('Lebka', '<b>Explorativní</b> anatomie hlavy');
    await createChapter('Hrudník', 'Anatomie hrudníku');
    await createChapter('Pánev', 'Explorativní metoda');
    await deliver();
    expect(await found('explorativni anatomie')).toEqual([both]);
    expect(await listed('explorativni anatomie')).toEqual([both]);
    expect(await found('anatomie EXPLORATIVNÍ')).toEqual([both]);
  });

  it('SRC-005 (#74): only block text is indexed — "paragraph", "data", "blocks", "b" or a tag find nothing', async () => {
    const id = await createChapter('Mozek', '<b>Explorativní</b> přístup');
    await deliver();
    expect((await index().findOne({ _id: id }))!.text).toBe('mozek explorativni pristup');
    for (const q of ['paragraph', 'data', 'blocks', 'text', '<b>', 'p0']) {
      expect(await found(q), q).toEqual([]);
      expect(await listed(q), q).toEqual([]);
    }
    expect(await found('explorativni')).toEqual([id]);
  });

  it('SRC-002: the query is literal — regex characters have no meaning and cause no error', async () => {
    const id = await createChapter('Programování', 'C++ (základy) programování');
    await createChapter('Jiné', 'C a základy');
    await deliver();
    expect(await found('C++ (základy)')).toEqual([id]);
    expect(await listed('C++ (základy)')).toEqual([id]);
    expect(await found('.*')).toEqual([]);
    expect(await found('[')).toEqual([]);
  });

  it('SRC-003: an empty or blank query returns nothing, not everything', async () => {
    await createChapter('Mozek', 'text');
    await deliver();
    expect(await found('')).toEqual([]);
    expect(await found('   ')).toEqual([]);
  });

  it('SRC-008: diacritics and case are ignored in names and text', async () => {
    const id = await createChapter('Explorativní test kapitola', 'Žluťoučký kůň');
    await deliver();
    expect(await found('explorativni')).toEqual([id]);
    expect(await found('ZLUTOUCKY kun')).toEqual([id]);
    expect(await listed('zlutoucky')).toEqual([id]);
  });

  it('SRC-006: a deleted chapter disappears from search (tombstone in the index)', async () => {
    const id = await createChapter('Mozek', 'mícha');
    await deliver();
    expect(await found('micha')).toEqual([id]);
    const del = await http()
      .delete(`/api/chapters/${id}?version=1`)
      .set(await alice());
    expect(del.status).toBe(204);
    await deliver();
    expect(await found('micha')).toEqual([]);
    expect(await index().findOne({ _id: id })).toMatchObject({ deleted: true, version: 2, text: '' });
  });

  it('AS-05/SRC-007: before the consumer runs a new chapter is found by name in the list, by content only after', async () => {
    const id = await createChapter('Lebka', 'Explorativní obsah');
    expect(await listed('lebka')).toEqual([id]);
    expect(await listed('explorativni')).toEqual([]);
    expect(await found('explorativni')).toEqual([]);
    await deliver();
    expect(await listed('explorativni')).toEqual([id]);
    expect(await found('lebka')).toEqual([id]);
  });

  it('an update re-indexes the current text; searchChapters answers QuickChapter[] (contract)', async () => {
    const id = await createChapter('Lebka', 'starý text');
    await deliver();
    const put = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        name: 'Lebka',
        description: null,
        content: { blocks: [para('nový obsah')] },
        mainModelId: 'm-1',
        subchapterModels: [],
        version: 1,
      });
    expect(put.status).toBe(200);
    await deliver();
    expect(await found('stary')).toEqual([]);
    expect(await found('novy obsah')).toEqual([id]);
    const res = await http()
      .get('/api/search/chapters?q=novy')
      .set(await alice());
    const validate = ajv.getSchema('https://mish.test/api/chapter.yaml#/components/schemas/QuickChapter')!;
    for (const item of res.body) expect(validate(item), JSON.stringify(validate.errors)).toBe(true);
  });

  it('400 for a missing or too long q; 401 anonymous', async () => {
    expect(
      (
        await http()
          .get('/api/search/chapters')
          .set(await alice())
      ).status,
    ).toBe(400);
    expect(
      (
        await http()
          .get(`/api/search/chapters?q=${'a'.repeat(501)}`)
          .set(await alice())
      ).status,
    ).toBe(400);
    expect((await http().get('/api/search/chapters?q=a')).status).toBe(401);
    expect((await http().post('/api/search/reindex').set('Idempotency-Key', 'key-1-abcdef')).status).toBe(401);
  });
});

// ---------------------------------------------------------------------------------------------------------- access

describe('DEVCR-M2-9 MINOR-1: a control character in q is 400, never 500', () => {
  it('searchChapters?q with a NUL or ESC → 400 REQUEST_INVALID (parameter q); a tab is whitespace', async () => {
    await createChapter('Lebka', 'mozek');
    await deliver();
    for (const q of ['a\u0000b', '\u0000', '\u001b[1m', '\u007f']) {
      const res = await http()
        .get('/api/search/chapters')
        .query({ q })
        .set(await bart());
      expect([JSON.stringify(q), res.status, res.body.code, res.body.errors?.[0]?.parameter]).toEqual([
        JSON.stringify(q),
        400,
        'REQUEST_INVALID',
        'q',
      ]);
    }
    expect(await found('lebka\tmozek')).toHaveLength(1);
  });
});

describe('access: the index never decides who sees what', () => {
  it('a student finds neither a draft nor an ungranted chapter, through searchChapters or listChapters?searchText', async () => {
    const draft = await createChapter('Koncept', 'společné slovo');
    const granted = await createChapter('Veřejná', 'společné slovo');
    await publish(granted);
    const ungranted = await createChapter('Bez zpřístupnění', 'společné slovo');
    await publish(ungranted);
    await t.db.collection('chapters').updateOne({ _id: ungranted as never }, { $set: { accessGrants: [] } });
    await deliver();
    expect(await found('spolecne slovo', bart)).toEqual([granted]);
    expect(await listed('spolecne slovo', bart)).toEqual([granted]);
    // a teacher sees all three (R35), sorted by name
    expect(await found('spolecne slovo', alice)).toEqual([ungranted, draft, granted]);
  });

  it('getChapterForIndex / iterateChaptersForIndex (no authorization) are used by no controller', () => {
    const modules = path.resolve(__dirname, '..');
    for (const dir of fs.readdirSync(modules)) {
      for (const file of fs.readdirSync(path.join(modules, dir)).filter((f) => f.endsWith('.controller.ts'))) {
        const source = fs.readFileSync(path.join(modules, dir, file), 'utf8');
        expect(source, `${dir}/${file}`).not.toMatch(/getChapterForIndex|iterateChaptersForIndex/);
      }
    }
  });
});

// ------------------------------------------------------------------------------------------- consumer (idempotence)

describe('the consumer is idempotent and order-safe (AS-04, docs/events.md)', () => {
  it('a double delivery of the same events leaves the index unchanged (relay dedup by eventId)', async () => {
    await createChapter('Lebka', 'text jedna');
    await createChapter('Mozek', 'text dva');
    await deliver();
    const before = await indexSnapshot();
    expect(before).toHaveLength(2);
    // A relay crash between the consumer's commit and the "published" mark: everything is delivered again.
    await outbox().updateMany({}, { $set: { status: 'pending', availableAt: new Date(0), leaseUntil: null } });
    expect(await deliver()).toBeGreaterThan(0);
    expect(await indexSnapshot()).toEqual(before);
  });

  it('the same event handled twice (without the relay’s dedup) changes nothing the second time (version)', async () => {
    const id = await createChapter('Lebka', 'text');
    const event = (await outbox().findOne({ 'envelope.type': 'ChapterCreated', 'envelope.aggregate.id': id }))!
      .envelope as EventEnvelope;
    const consumer = app.get(SearchConsumer);
    const client = app.get<MongoClient>(KIT_MONGO);
    const handle = async () => {
      const session = client.startSession();
      try {
        await session.withTransaction(() => consumer.handle(event, session));
      } finally {
        await session.endSession();
      }
    };
    await handle();
    const once = await indexSnapshot();
    await handle();
    expect(await indexSnapshot()).toEqual(once);
  });

  it('a delete that overtakes a delayed change: the tombstone stays and an older write is refused', async () => {
    const id = await createChapter('Lebka', 'text');
    await deliver();
    const put = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        name: 'Lebka',
        description: null,
        content: { blocks: [para('jiný')] },
        mainModelId: 'm-1',
        subchapterModels: [],
        version: 1,
      });
    expect(put.status).toBe(200);
    expect(
      (
        await http()
          .delete(`/api/chapters/${id}?version=2`)
          .set(await alice())
      ).status,
    ).toBe(204);
    // ChapterUpdated v2 fails and waits; ChapterDeleted v3 goes first.
    await outbox().updateMany(
      { 'envelope.type': 'ChapterUpdated', status: 'pending' },
      { $set: { availableAt: new Date(Date.now() + 3600_000) } },
    );
    await deliver();
    expect(await index().findOne({ _id: id })).toMatchObject({ deleted: true, version: 3 });
    await outbox().updateMany({ status: 'pending' }, { $set: { availableAt: new Date(0) } });
    await deliver();
    expect(await index().findOne({ _id: id })).toMatchObject({ deleted: true, version: 3 });
    // a reindex that read the chapter (v2) before it was deleted cannot bring it back either
    const client = app.get<MongoClient>(KIT_MONGO);
    const appIndex = client.db().collection<SearchEntryDocument>(SEARCH_CHAPTERS_COLLECTION);
    const session = client.startSession();
    try {
      const chapter: ChapterForIndex = {
        id,
        name: 'Lebka',
        state: 'draft',
        version: 2,
        content: { blocks: [] } as never,
      };
      expect(
        await session.withTransaction(() =>
          applyEntry(appIndex, liveEntry(chapter, new Date()), session, { replaceSameVersion: true }),
        ),
      ).toBe(false);
      expect(await session.withTransaction(() => applyEntry(appIndex, tombstone(id, 3, new Date()), session))).toBe(
        false,
      );
    } finally {
      await session.endSession();
    }
    expect(await found('lebka')).toEqual([]);
  });
});

// --------------------------------------------------------------------------------------------------------- reindex

describe('reindexSearch: from primary data, one at a time, searching from the old index meanwhile (F08)', () => {
  const chapterDoc = (id: string, name: string, text: string, version = 1) => {
    const now = new Date();
    return {
      _id: id as never,
      name,
      nameKey: name.toLowerCase(),
      description: null,
      content: { blocks: [para(text)] },
      mainModelId: 'm-1',
      subchapterModels: [],
      modelIds: ['m-1'],
      state: 'draft',
      ownerId: 'alice',
      creatorId: 'alice',
      creatorName: null,
      created: now,
      updated: now,
      version,
      accessGrants: [],
    };
  };
  const reindex = async (key: string) =>
    http()
      .post('/api/search/reindex')
      .set(await carol())
      .set('Idempotency-Key', key);

  it('after reindex the index equals the chapters: the same ids and the same texts; ghosts and stale texts gone', async () => {
    // Chapters written without events (as after a restore), an index with a stale text (same version, old rules)
    // and an entry of a chapter that does not exist.
    await t.db
      .collection('chapters')
      .insertMany([
        chapterDoc('c-1', 'Lebka', 'Explorativní anatomie'),
        chapterDoc('c-2', 'Mozek', 'Mícha a <i>mozeček</i>', 4),
        chapterDoc('c-3', 'Pánev', 'Kosti pánve'),
      ]);
    await index().insertMany([
      { _id: 'c-2', text: 'mozek zastaraly text', version: 4, deleted: false, indexedAt: new Date(0) },
      { _id: 'ghost', text: 'duch', version: 1, deleted: false, indexedAt: new Date(0) },
    ]);
    const res = await reindex('reindex-key-1');
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect(res.body).toMatchObject({ kind: 'search-reindex', state: 'queued', resource: { type: 'search-index' } });
    expect(res.headers['location']).toBe(`/api/operations/${res.body.id}`);
    await app.get(QueueWorker).drain();
    expect((await t.db.collection('operations').findOne({ _id: res.body.id }))!['state']).toBe('succeeded');

    const chapters = await t.db.collection('chapters').find().toArray();
    const expected = chapters
      .map((c) => ({ id: String(c._id), text: indexText({ name: c['name'], content: c['content'] }) }))
      .sort((a, b) => a.id.localeCompare(b.id));
    const actual = (await index().find({ deleted: false }).toArray())
      .map((e) => ({ id: e._id, text: e.text }))
      .sort((a, b) => a.id.localeCompare(b.id));
    expect(actual).toEqual(expected);
    expect(await found('mozecek', carol)).toEqual(['c-2']);
    expect(await found('zastaraly', carol)).toEqual([]);
  });

  it('only one runs: a second request returns the running operation; after it finished a new one starts', async () => {
    const first = await reindex('reindex-key-a');
    const second = await reindex('reindex-key-b');
    expect(second.status).toBe(202);
    expect(second.body.id).toBe(first.body.id);
    expect(await t.db.collection('operations').countDocuments({ kind: 'search-reindex' })).toBe(1);
    await app.get(QueueWorker).drain();
    const third = await reindex('reindex-key-c');
    expect(third.body.id).not.toBe(first.body.id);
    await app.get(QueueWorker).drain();
  });

  it('concurrent requests start exactly one reindex', async () => {
    const results = await Promise.all(['k-p1-abcdef', 'k-p2-abcdef', 'k-p3-abcdef'].map((k) => reindex(k)));
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(await t.db.collection('operations').countDocuments({ kind: 'search-reindex' })).toBe(1);
    await app.get(QueueWorker).drain();
  });

  it('during the rebuild, search answers from the old index', async () => {
    await t.db
      .collection('chapters')
      .insertMany([chapterDoc('c-1', 'Lebka', 'nový text'), chapterDoc('c-2', 'Mozek', 'nový text')]);
    await index().insertMany([
      { _id: 'c-1', text: 'lebka stary', version: 1, deleted: false, indexedAt: new Date(0) },
      { _id: 'c-2', text: 'mozek stary', version: 1, deleted: false, indexedAt: new Date(0) },
    ]);
    const api = app.get(ChaptersPublicApi);
    const original = api.iterateChaptersForIndex.bind(api);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let reachedGate!: () => void;
    const atGate = new Promise<void>((r) => (reachedGate = r));
    vi.spyOn(api, 'iterateChaptersForIndex').mockImplementation(async function* () {
      let n = 0;
      for await (const c of original()) {
        if (n++ === 1) {
          reachedGate();
          await gate;
        }
        yield c;
      }
    });
    await reindex('reindex-key-gate');
    const running = app.get(QueueWorker).drain();
    await atGate;
    // c-1 is rebuilt, c-2 not yet: its old text still answers, nothing is missing meanwhile
    expect(await found('mozek stary', carol)).toEqual(['c-2']);
    expect(await found('lebka', carol)).toEqual(['c-1']);
    release();
    await running;
    expect(await found('stary', carol)).toEqual([]);
    expect(await found('novy text', carol)).toEqual(['c-1', 'c-2']);
  });
});

// ------------------------------------------------------------------------------------- matrix cells (generated)

const cases = [
  ...cellCases(matrix, 'searchChapters', { complementary: [['published', 'draft']] }),
  ...cellCases(matrix, 'reindexSearch'),
];

async function seedCase(c: CellCase, sub: string): Promise<void> {
  const facts = c.resource(sub);
  const conditions = facts.conditions ?? {};
  const owned = facts.ownerId === sub || conditions['chapter-owner'] === true;
  const now = new Date();
  await t.db.collection('chapters').insertOne({
    _id: 'ch-1' as never,
    name: 'Lebka',
    nameKey: 'lebka',
    description: null,
    content: { blocks: [para('hledane slovo')] },
    mainModelId: 'm-1',
    subchapterModels: [],
    modelIds: ['m-1'],
    state: conditions['published'] === true ? 'published' : 'draft',
    ownerId: owned ? sub : 'someone-else',
    creatorId: owned ? sub : 'someone-else',
    creatorName: null,
    created: now,
    updated: now,
    version: 1,
    accessGrants:
      conditions['access-grant'] === true
        ? [
            {
              id: 'g-all',
              target: { type: 'all-authenticated' },
              validFrom: null,
              validTo: null,
              origin: { type: 'direct' },
              creatorId: 'x',
              created: now,
            },
          ]
        : [],
  });
  await index().insertOne({ _id: 'ch-1', text: 'lebka hledane slovo', version: 1, deleted: false, indexedAt: now });
}

let caseKey = 0;
async function callCase(c: CellCase) {
  const sub = `${c.role}-sub`;
  await seedCase(c, sub);
  const headers = await bearer(sub, [c.role]);
  return c.operationId === 'searchChapters'
    ? http().get('/api/search/chapters?q=hledane').set(headers)
    : http().post('/api/search/reindex').set(headers).set('Idempotency-Key', `cell-key-${++caseKey}-abcdef`);
}

describe('search: every matrix cell over HTTP (generated)', () => {
  it.each(cases.filter((c) => c.shadowedBy === undefined).map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const res = await callCase(c);
    if (c.operationId === 'searchChapters') {
      // Search never answers 403: an allowed cell finds ch-1, a denied one leaves it out.
      expect(res.status).toBe(200);
      expect((res.body as { id: string }[]).map((e) => e.id).includes('ch-1')).toBe(c.expected.allowed);
      return;
    }
    if (c.expected.allowed) {
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      return;
    }
    expect(res.status).toBe(c.expected.status);
    const gate = requiredRoles(matrix, c.operationId);
    expect(res.body.code).toBe(gate.length > 0 && !gate.includes(c.role) ? 'ROLE_REQUIRED' : 'NOT_PERMITTED');
    expect(await t.db.collection('operations').countDocuments()).toBe(0);
  });

  it.each(
    cases.filter((c) => c.shadowedBy !== undefined).map((c) => [`${c.name} → allowed by ${c.shadowedBy}`, c] as const),
  )('%s', async (_, c) => {
    const res = await callCase(c);
    expect((res.body as { id: string }[]).map((e) => e.id)).toContain('ch-1');
  });

  it('covers every role of search.reindex and of the chapter read actions on searchChapters', () => {
    const covered = new Set(cases.map((c) => `${c.action}/${c.role}`));
    for (const a of ['search.reindex', 'chapter.read-granted', 'chapter.read-own', 'chapter.read-others'])
      for (const r of ['student', 'teacher', 'admin']) expect(covered).toContain(`${a}/${r}`);
  });
});

// ------------------------------------------------------------------------------------------------ index migration

describe('index migration of the search collection', () => {
  it('creates the tombstone TTL and the clean-up index, and a second run applies nothing', async () => {
    const db = await testDatabase(inject('mongoUrl'));
    try {
      expect(await runMigrations({ url: db.url })).toContain('20261129000200-search-indexes.cjs');
      const indexes = await db.db.collection(SEARCH_CHAPTERS_COLLECTION).indexes();
      expect(indexes.find((i) => i.name === 'expireAt_ttl')?.expireAfterSeconds).toBe(0);
      expect(indexes.map((i) => i.name)).toContain('deleted_indexedAt');
      expect(await runMigrations({ url: db.url })).toEqual([]);
    } finally {
      await db.close();
    }
  });
});
