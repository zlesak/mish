import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { BSON, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import { repeatAfterLostCommit } from '../../lost-commit';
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
import { FlagsModule } from '../../../src/modules/flags';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { ChaptersModule, ChaptersPublicApi, type ChapterForIndex } from '../../../src/modules/chapters';
import { ModelsPublicApi, type PublishedModelRef } from '../../../src/modules/models';
import { OperationsModule, OperationsService } from '../../../src/modules/operations';
import { failFinalWrite } from '../../shared/final-write';
import { UsersModule } from '../../../src/modules/users';
import { SearchModule } from '../../../src/modules/search/index';
import { normalizeSearchText } from '@mish/content';
import { CONTENT_LIMITS, parseContent, storedDocumentBytes } from '@mish/content/schema';
import {
  applyEntry,
  ENTRY_BUDGET,
  indexParts,
  indexText,
  liveEntry,
  SEARCH_CHAPTERS_COLLECTION,
  SEARCH_STATE_COLLECTION,
  tombstone,
  type SearchEntryDocument,
} from '../../../src/modules/search/search-entry';
import { SearchConsumer } from '../../../src/modules/search/search.consumer';
import { SnippetService } from '../../../src/modules/search/snippets.service';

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
for (const file of ['common.yaml', 'chapter.yaml', 'search.yaml']) {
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
    expect((res.body as { id: string }[]).map((c) => c.id)).toEqual([id]);
    expect(res.body[0]).not.toHaveProperty('mainModelPictureId');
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
    const modules = path.resolve(__dirname, '../../../src/modules');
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
      nameKey: normalizeSearchText(name),
      description: null,
      content: { blocks: [para(text)] },
      mainModelId: 'm-1',
      subchapterModels: [],
      modelIds: ['m-1'],
      state: 'draft',
      ownerId: 'alice',
      creatorId: 'alice',
      creatorName: null,
      creatorNameKey: '',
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

  it('a start whose commit is not answered is not started a second time (#737)', async () => {
    const operations = () => t.db.collection<{ _id: string }>('operations').find().toArray();
    const made = await repeatAfterLostCommit(
      app.get<MongoClient>(KIT_MONGO),
      async () => (await operations()).length > 0,
      async () => reindex('lost-commit-reindex'),
    );
    expect((await operations()).map((o) => o._id)).toEqual([made]);
    await app.get(QueueWorker).drain();
  });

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

  it('the final write fails once: the job runs again and succeeds, the index written once (#566)', async () => {
    await t.db.collection('chapters').insertOne(chapterDoc('c-1', 'Lebka', 'Explorativní anatomie'));
    const res = await reindex('reindex-key-final');
    failFinalWrite(app.get(OperationsService));
    // The second attempt waits for its backoff (5 s): made due at once.
    await expect
      .poll(async () => {
        await t.db.collection(JOBS_COLLECTION).updateMany({ state: 'queued' }, { $set: { runAt: new Date() } });
        await app.get(QueueWorker).drain();
        return (await t.db.collection('operations').findOne({ _id: res.body.id }))!['state'] as string;
      })
      .toBe('succeeded');
    expect(await index().countDocuments()).toBe(1);
    vi.restoreAllMocks();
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

// -------------------------------------------------------------------------------------- PV-11 snippets (SRC-022…025)

describe('PV-11 (#53): snippets per subchapter, after the access filter, at most `limit` hits', () => {
  const erik = () => bearer('erik', ['student']);
  const head = (id: string, text: string) => ({ id, type: 'header', data: { text, level: 1 } });
  type Hit = {
    id: string;
    name: string;
    snippets: { subchapterId: string | null; text: string; highlights: unknown[] }[];
  };
  const search = async (query: Record<string, unknown>, who = alice) =>
    http()
      .get('/api/search/chapters')
      .query(query)
      .set(await who());
  const hits = async (q: string, who = alice, extra: Record<string, unknown> = {}): Promise<Hit[]> => {
    const res = await search({ q, ...extra }, who);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Hit[];
  };
  const grant = (over: Record<string, unknown> = {}) => ({
    id: `g-${Math.random().toString(36).slice(2, 10)}`,
    target: { type: 'all-authenticated' },
    validFrom: null,
    validTo: null,
    origin: { type: 'direct' },
    creatorId: 'alice',
    created: new Date(),
    ...over,
  });
  /** A chapter written straight into both collections (as the consumer would index it), with any grants and state. */
  async function seed(id: string, name: string, text: string, extra: Record<string, unknown> = {}) {
    const now = new Date();
    const doc = {
      _id: id as never,
      name,
      nameKey: name.toLowerCase(),
      description: null,
      content: { blocks: [head(`h-${id}`, 'Podkapitola'), para(text)] },
      mainModelId: 'm-1',
      subchapterModels: [],
      modelIds: ['m-1'],
      state: 'published',
      ownerId: 'alice',
      creatorId: 'alice',
      creatorName: null,
      created: now,
      updated: now,
      version: 1,
      accessGrants: [],
      ...extra,
    };
    await t.db.collection('chapters').insertOne(doc);
    await index().insertOne(
      liveEntry({ id, name, state: doc.state as 'published', version: 1, content: doc.content as never }, now),
    );
  }
  const day = 24 * 3600_000;

  it('SRC-022: a hit carries ≤ 3 snippets with their subchapter ids; a match only in the name has none (contract)', async () => {
    const id = await createChapter('Mozek', 'x');
    const put = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        name: 'Mozek',
        description: null,
        content: {
          blocks: [
            para('Úvod o hlavě.', 'i0'),
            head('h1', 'Kůra'),
            para('Mozeček a kůra.', 'p1'),
            head('h2', 'Kmen'),
            para('Bez shody.', 'p2'),
            head('h5', 'Shrnutí'),
            para('Poškozený mozeček.', 'p5'),
          ],
        },
        mainModelId: 'm-1',
        subchapterModels: [],
        version: 1,
      });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    const byName = await createChapter('Mozeček v názvu', 'nic dalšího');
    await deliver();
    const found = await hits('mozecek');
    // By the folded name: "mozecek v nazvu" before "mozek".
    expect(found.map((h) => h.id)).toEqual([byName, id]);
    expect(found[1]!.snippets.map((s) => [s.subchapterId, s.text])).toEqual([
      ['h1', 'Kůra Mozeček a kůra.'],
      ['h5', 'Shrnutí Poškozený mozeček.'],
    ]);
    expect(found[1]!.snippets[0]!.highlights).toEqual([{ start: 5, length: 7 }]);
    expect(found[0]!.snippets).toEqual([]);
    const validate = ajv.getSchema('https://mish.test/api/search.yaml#/components/schemas/ChapterSearchHit')!;
    for (const item of found) expect(validate(item), JSON.stringify(validate.errors)).toBe(true);
  });

  it('SRC-023: the highlight lands on the original letters behind decomposed diacritics', async () => {
    await seed('c-d', 'Rozložené', 'Z\u030Clutoucky\u0301 ku\u030An\u030C a mozec\u030Cek r\u030Ci\u0301di\u0301.');
    const [hit] = await hits('mozecek', carol);
    const snippet = hit!.snippets[0]!;
    const [h] = snippet.highlights as { start: number; length: number }[];
    expect(snippet.text.slice(h!.start, h!.start + h!.length)).toBe('mozec\u030Cek');
  });

  it('SRC-024: erik gets neither a chapter nor any of its text when he may not read it (drafts, no grant, grant out of its dates, foreign grants)', async () => {
    const now = Date.now();
    await seed('c-ok', 'A dostupná', 'mozecek viditelne', { accessGrants: [grant()] });
    await seed('c-course', 'B kurzem', 'mozecek kurzove', {
      accessGrants: [grant({ origin: { type: 'course', courseId: 'k-1' }, validTo: new Date(now + day) })],
    });
    await seed('c-draft', 'C koncept', 'mozecek tajnekoncept', { state: 'draft', accessGrants: [grant()] });
    await seed('c-none', 'D nesdílená', 'mozecek tajnenesdilene');
    await seed('c-past', 'E prošlá', 'mozecek tajneprosle', {
      accessGrants: [grant({ validFrom: new Date(now - 3 * day), validTo: new Date(now - day) })],
    });
    await seed('c-future', 'F budoucí', 'mozecek tajnebudouci', {
      accessGrants: [grant({ validFrom: new Date(now + day) })],
    });
    await seed('c-course-old', 'G starý kurz', 'mozecek tajnekurz', {
      accessGrants: [grant({ origin: { type: 'course', courseId: 'k-2' }, validTo: new Date(now - day) })],
    });
    await seed('c-user', 'H pro jiného', 'mozecek tajnejiny', {
      accessGrants: [grant({ target: { type: 'user', userId: 'bart' } })],
    });
    await seed('c-group', 'I pro skupinu', 'mozecek tajneskupina', {
      accessGrants: [grant({ target: { type: 'group', groupId: 'g-cizi' } })],
    });
    const res = await search({ q: 'mozecek' }, erik);
    expect(res.status).toBe(200);
    expect((res.body as Hit[]).map((h) => h.id)).toEqual(['c-ok', 'c-course']);
    expect((res.body as Hit[]).map((h) => h.snippets.length)).toEqual([1, 1]);
    expect(JSON.stringify(res.body)).not.toMatch(/tajne/u);
    // the same chapters for their owner, so the seeds do match
    expect((await hits('mozecek tajne', alice)).map((h) => h.id)).toHaveLength(7);
    // a query that matches only unreadable chapters answers an empty list, nothing else
    const none = await search({ q: 'tajne' }, erik);
    expect(none.body).toEqual([]);
  });

  it('SRC-025: at most `limit` hits (default and max 50), counted after the access filter; 51, 0 or text → 400', async () => {
    for (let i = 0; i < 55; i++)
      await seed(`c-a${String(i).padStart(2, '0')}`, `A${String(i).padStart(2, '0')}`, 'kost', { state: 'draft' });
    for (let i = 0; i < 3; i++) await seed(`c-z${i}`, `Z${i}`, 'kost', { accessGrants: [grant()] });
    expect(await hits('kost', alice)).toHaveLength(50);
    expect((await hits('kost', alice, { limit: 3 })).map((h) => h.name)).toEqual(['A00', 'A01', 'A02']);
    // the drafts sort first, yet erik's limit counts only what he may read
    expect((await hits('kost', erik)).map((h) => h.id)).toEqual(['c-z0', 'c-z1', 'c-z2']);
    expect((await hits('kost', erik, { limit: 2 })).map((h) => h.id)).toEqual(['c-z0', 'c-z1']);
    for (const limit of ['51', '0', 'abc', '1.5']) {
      const res = await search({ q: 'kost', limit }, alice);
      expect([limit, res.status, res.body.code, res.body.errors?.[0]?.parameter]).toEqual([
        limit,
        400,
        'REQUEST_INVALID',
        'limit',
      ]);
    }
  });

  it('the consumer and the reindex write the parts; an entry from before PV-11 gets them by reindex', async () => {
    const id = await createChapter('Lebka', 'Mozeček');
    await deliver();
    expect((await index().findOne({ _id: id }))!.parts).toEqual(indexParts({ blocks: [para('Mozeček', 'p0')] }));
    await index().updateOne({ _id: id }, { $unset: { parts: '' } });
    expect((await hits('mozecek'))[0]!.snippets).toEqual([]);
    const res = await http()
      .post('/api/search/reindex')
      .set(await carol())
      .set('Idempotency-Key', 'reindex-parts-abcdef');
    expect(res.status).toBe(202);
    await app.get(QueueWorker).drain();
    expect((await hits('mozecek'))[0]!.snippets).toEqual([
      { subchapterId: null, text: 'Mozeček', highlights: [{ start: 0, length: 7 }] },
    ]);
  });
});

// ------------------------------------------------------------------- PV-11 round 2 (DEVCR MAJOR-1, MINOR-2, NIT-2)

describe('PV-11 round 2: a valid 2 MiB chapter is indexed within budget; reindex goes on past a failure', () => {
  const now = () => new Date();
  const chapterDoc = (id: string, name: string, content: unknown, extra: Record<string, unknown> = {}) => ({
    _id: id as never,
    name,
    nameKey: name.toLowerCase(),
    description: null,
    content,
    mainModelId: 'm-1',
    subchapterModels: [],
    modelIds: ['m-1'],
    state: 'draft',
    ownerId: 'alice',
    creatorId: 'alice',
    creatorName: null,
    created: now(),
    updated: now(),
    version: 1,
    accessGrants: [],
    ...extra,
  });
  /** Paragraphs of `unit` repeated, as large as a valid stored chapter may be (DEVCR probe-size.mjs). */
  function bigContent(unit: string, marker: string) {
    const para = unit.repeat(Math.ceil(1000 / unit.length));
    const blocks: unknown[] = [{ id: 'h1', type: 'header', data: { text: 'Velká', level: 1 } }];
    blocks.push({ id: 'm', type: 'paragraph', data: { text: `začátek ${marker} konec` } });
    for (let i = 0; ; i++) {
      const next = {
        time: 1,
        version: '2.31.0',
        blocks: [...blocks, { id: `b${i}`, type: 'paragraph', data: { text: para } }],
      };
      if (storedDocumentBytes(next) > CONTENT_LIMITS.documentBytes - 4096) break;
      blocks.push(next.blocks.at(-1));
    }
    const content = { time: 1, version: '2.31.0', blocks };
    expect((parseContent(content) as { ok: boolean }).ok).toBe(true);
    return content;
  }
  async function consume(chapterId: string, version = 1) {
    const consumer = app.get(SearchConsumer);
    const client = app.get<MongoClient>(KIT_MONGO);
    const session = client.startSession();
    try {
      await session.withTransaction(() =>
        consumer.handle(
          {
            type: 'ChapterCreated',
            version: 1,
            data: { chapterId, name: 'K', state: 'draft', version },
          } as unknown as EventEnvelope,
          session,
        ),
      );
    } finally {
      await session.endSession();
    }
  }

  it.each([
    ['q + combining acute (no precomposed form)', 'q́', true],
    ['Czech NFD (pasted from macOS)', 'Příliš žluťoučký kůň úpěl ďábelské ódy. '.normalize('NFD'), true],
    ['q + 3 combining marks', 'q́̂̃', true],
    ['ligature ﬁ', 'ﬁ', true],
    ['Hangul (NFD triples it): over budget, so no parts', '한글 ', false],
  ] as const)('%s: written, under ENTRY_BUDGET, searchable', { timeout: 120_000 }, async (label, unit, withParts) => {
    // ~2 MiB per case: slow on shared CI runners, so a generous timeout and an id of its own per case (a case that
    // times out keeps running and must not collide with the next one).
    const id = `c-big-${label.length}-${unit.codePointAt(0)}`;
    const content = bigContent(unit, 'mozecekvelky');
    await t.db.collection('chapters').insertOne(chapterDoc(id, 'Velká', content));
    await consume(id);
    const stored = await index().findOne({ _id: id });
    expect(stored).not.toBeNull();
    expect(BSON.calculateObjectSize(stored!)).toBeLessThanOrEqual(ENTRY_BUDGET);
    const [hit] = await (async () => {
      const res = await http()
        .get('/api/search/chapters')
        .query({ q: 'mozecekvelky' })
        .set(await alice());
      expect(res.status).toBe(200);
      return res.body as { id: string; snippets: { text: string }[] }[];
    })();
    expect(hit?.id).toBe(id);
    if (withParts) {
      expect(hit!.snippets).toHaveLength(1);
      expect(hit!.snippets[0]!.text).toMatch(/^Velká začátek mozecekvelky konec/u);
    } else expect(stored).toMatchObject({ parts: [], partsOmitted: true });
  });

  it('reindex: a chapter that fails is logged and counted, the others are indexed and the clean-up still runs', async () => {
    await t.db
      .collection('chapters')
      .insertMany([
        chapterDoc('c-1', 'Lebka', { blocks: [para('jedna')] }),
        chapterDoc('c-2', 'Mozek', { blocks: [para('dva')] }),
        chapterDoc('c-3', 'Pánev', { blocks: [para('tri')] }),
      ]);
    await index().insertMany([
      { _id: 'c-2', text: 'mozek stary text', version: 1, deleted: false, indexedAt: new Date(0) },
      { _id: 'ghost', text: 'duch', version: 1, deleted: false, indexedAt: new Date(0) },
    ]);
    const api = app.get(ChaptersPublicApi);
    const original = api.iterateChaptersForIndex.bind(api);
    vi.spyOn(api, 'iterateChaptersForIndex').mockImplementation(async function* () {
      for await (const c of original()) {
        if (c.id !== 'c-2') yield c;
        else
          yield {
            ...c,
            get content(): never {
              throw new Error('unreadable content');
            },
          };
      }
    });
    const res = await http()
      .post('/api/search/reindex')
      .set(await carol())
      .set('Idempotency-Key', 'reindex-fail-abcdef');
    expect(res.status).toBe(202);
    await app.get(QueueWorker).drain();
    expect((await t.db.collection('operations').findOne({ _id: res.body.id }))!['state']).toBe('succeeded');
    expect(
      (
        await index()
          .find({}, { projection: { _id: 1 } })
          .toArray()
      )
        .map((d) => d._id)
        .sort(),
    ).toEqual(['c-1', 'c-3']);
    // the failed chapter's old entry is gone with the clean-up: no stale text stays searchable
    expect(await found('stary', carol)).toEqual([]);
    const failures = log.lines().filter((l) => l['event.action'] === 'search-reindex-failed');
    expect(failures.map((l) => [l['chapter.id'], l['search.failed']])).toEqual([['c-2', undefined]]);
    expect(log.lines().findLast((l) => l['event.action'] === 'search-reindex-done')?.['search.failed']).toBe(1);
  });

  it('MINOR-2: an index entry older than the chapter gives no snippets (never stale text)', async () => {
    const id = await createChapter('Lebka', 'Mozeček starý');
    await deliver();
    const put = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        name: 'Lebka',
        description: null,
        content: { blocks: [para('Mozeček nový')] },
        mainModelId: 'm-1',
        subchapterModels: [],
        version: 1,
      });
    expect(put.status).toBe(200);
    // the consumer has not run: the entry still has version 1 and the old text
    const [stale] = await (
      await http()
        .get('/api/search/chapters')
        .query({ q: 'mozecek' })
        .set(await alice())
    ).body;
    expect(stale).toMatchObject({ id, version: 2, snippets: [] });
    await deliver();
    const [fresh] = (
      await http()
        .get('/api/search/chapters')
        .query({ q: 'mozecek' })
        .set(await alice())
    ).body;
    expect(fresh.snippets.map((s: { text: string }) => s.text)).toEqual(['Mozeček nový']);
  });

  it('MINOR-3: the server sends one segment per subchapter, so a long subchapter does not crowd out the next ones', async () => {
    const words = (n: number) => Array.from({ length: n }, (_, i) => `kost${i}`).join(' ');
    const content = {
      blocks: [
        { id: 'h', type: 'header', data: { text: 'Dlouhá', level: 1 } },
        para(words(3000), 'p1'),
        { id: 'i', type: 'header', data: { text: 'Druhá', level: 1 } },
        para('kost znovu', 'p2'),
      ],
    };
    await index().insertOne(
      liveEntry({ id: 'c-long', name: 'L', state: 'draft', version: 1, content } as never, now()),
    );
    expect((await index().findOne({ _id: 'c-long' }))!.parts!.length).toBeGreaterThan(5);
    const snippets = await app.get(SnippetService).forReadable([{ id: 'c-long', version: 1 }], ['kost']);
    expect(snippets.get('c-long')!.map((s) => s.subchapterId)).toEqual(['h', 'i']);
  });

  it('NIT-2: SnippetService reads only the chapters it is given, at their version', async () => {
    await index().insertMany(
      ['a', 'b'].map((id) =>
        liveEntry({ id, name: id, state: 'draft', version: 1, content: { blocks: [para('kost')] } as never }, now()),
      ),
    );
    const snippets = await app.get(SnippetService).forReadable([{ id: 'a', version: 1 }], ['kost']);
    expect([...snippets.keys()]).toEqual(['a']);
    expect((await app.get(SnippetService).forReadable([{ id: 'a', version: 2 }], ['kost'])).get('a')).toEqual([]);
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
  await index().insertOne({
    _id: 'ch-1',
    text: 'lebka hledane slovo',
    version: 1,
    deleted: false,
    indexedAt: now,
    parts: indexParts({ blocks: [para('hledane slovo')] }),
  });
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
      // SRC-024: the snippet comes with the chapter or not at all; a denied cell's body holds none of its text.
      if (c.expected.allowed)
        expect(res.body[0].snippets).toEqual([expect.objectContaining({ text: 'hledane slovo' })]);
      else expect(JSON.stringify(res.body)).not.toContain('slovo');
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
