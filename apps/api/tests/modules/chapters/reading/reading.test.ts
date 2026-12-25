import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  DomainEventPublisher,
  learnerKey,
  LearningEventPublisher,
  loadMatrix,
  OUTBOX_COLLECTION,
  ServiceKitModule,
  type LearningEventData,
  type OutboxDocument,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { FlagsModule } from '../../../../src/modules/flags';
import { configureApp, createExpress } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { CoursesModule } from '../../../../src/modules/courses';
import { ModelsPublicApi } from '../../../../src/modules/models';
import { UsersModule } from '../../../../src/modules/users';
import {
  CHAPTERS_COLLECTION,
  GROUP_GUARDS_COLLECTION,
  type ChapterDocument,
} from '../../../../src/modules/chapters/chapter';
import { ChaptersModule, ChaptersPublicApi } from '../../../../src/modules/chapters/index';
import { ChapterTextSearch, OwnerDirectory } from '../../../../src/modules/chapters/ports';
import {
  MAX_READ_SUBCHAPTERS,
  READING_COLLECTION,
  readingId,
  type ReadingDocument,
} from '../../../../src/modules/chapters/reading/reading';
import { ReadingSummarySource } from '../../../../src/modules/chapters/reading/summary';

// Reading progress (#88, ADR 0007 R56; CH-030, CH-031, CH-032, S12) on a Testcontainers Mongo replica set: the three
// operations over HTTP, the union write, access as `getChapter` decides it, only the caller's own row, and what happens
// to the progress when the chapter or the user goes. The generated matrix cells are in chapters.test.ts.

const repoRoot = path.resolve(__dirname, '../../../../../..');
const matrix = loadMatrix();

const fakeModels = {
  getModelForQuiz: async () => null,
  getPublishedModels: async () => [],
  getAreas: async () => null,
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async () => new Map(),
} satisfies ModelsPublicApi;
@Global()
@Module({
  providers: [
    { provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } satisfies ChapterTextSearch },
  ],
  exports: [ChapterTextSearch],
})
class FakeTextSearchModule {}

const TEST_LEARNER_KEY = 'mish-test-learner-key-0000000000000000';
/** The flag `analytics.collect` as the tests set it (off by default, as in production; AN-007). */
const learningSwitch = { collect: false };
/** The kit's publisher as the global `analytics` module provides it in the app, bound to the switch above. */
@Global()
@Module({
  providers: [
    {
      provide: LearningEventPublisher,
      inject: [DomainEventPublisher],
      useFactory: (events: DomainEventPublisher) =>
        new LearningEventPublisher(events, {
          key: TEST_LEARNER_KEY,
          release: 'test',
          enabled: () => learningSwitch.collect,
        }),
    },
  ],
  exports: [LearningEventPublisher],
})
class LearningTestModule {}

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const log = captureLogger();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  await runMigrations({ url: t.url });
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      FakeTextSearchModule,
      LearningTestModule,
      FlagsModule.forRoot(defaultFlagValues()),
      UsersModule,
      CoursesModule,
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModels)
    .overrideProvider(OwnerDirectory)
    .useValue({
      isTeacher: async () => true,
      displayNames: async () => new Map(),
      profiles: async () => new Map(),
    } satisfies OwnerDirectory)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  for (const c of [
    CHAPTERS_COLLECTION,
    READING_COLLECTION,
    OUTBOX_COLLECTION,
    'kit_idempotency',
    'courses_groups',
    'courses_join_attempts',
    GROUP_GUARDS_COLLECTION,
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const as = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const bart = () => as('bart', ['student']);
const erik = () => as('erik', ['student']);
const alice = () => as('alice', ['teacher']);
const carol = () => as('carol', ['admin']);
const chapters = () => t.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);
const reading = () => t.db.collection<ReadingDocument>(READING_COLLECTION);

const para = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, level: number, text: string) => ({ id, type: 'header', data: { text, level } });
/** Intro, then subchapters h1 (with a nested h2 in the first), h2 and h3 (second, third). */
const blocks = () => [
  para('p0', 'Úvod'),
  h('h1', 1, 'Mozkovna'),
  h('s1', 2, 'Kost týlní'),
  para('p1', 'Text'),
  h('h2', 1, 'Obličej'),
  para('p2', 'Text'),
  h('h3', 1, 'Spodina'),
  para('p3', 'Text'),
];

interface SeedOptions {
  state?: 'draft' | 'published';
  ownerId?: string;
  blocks?: unknown[];
  grant?: boolean;
}
/** A chapter straight into the collection: published for every signed-in user unless the test says otherwise. */
async function seedChapter(id: string, options: SeedOptions = {}): Promise<void> {
  const now = new Date();
  const state = options.state ?? 'published';
  await chapters().insertOne({
    _id: id,
    name: `Kapitola ${id}`,
    nameKey: `kapitola ${id}`,
    creatorNameKey: '',
    description: null,
    content: { blocks: options.blocks ?? blocks() } as never,
    mainModelId: 'm-1',
    subchapterModels: [],
    modelIds: ['m-1'],
    state,
    ownerId: options.ownerId ?? 'alice',
    creatorId: options.ownerId ?? 'alice',
    creatorName: null,
    created: now,
    updated: now,
    version: 1,
    accessGrants:
      (options.grant ?? state === 'published')
        ? [
            {
              id: 'g-all',
              target: { type: 'all-authenticated' },
              validFrom: null,
              validTo: null,
              origin: { type: 'direct' },
              creatorId: 'alice',
              created: now,
            },
          ]
        : [],
  });
}

const put = async (who: () => Promise<{ Authorization: string }>, id: string, body: unknown) =>
  http()
    .put(`/api/chapters/${id}/reading-progress`)
    .set(await who())
    .send(body as object);
const get = async (who: () => Promise<{ Authorization: string }>, id: string) =>
  http()
    .get(`/api/chapters/${id}/reading-progress`)
    .set(await who());
const list = async (who: () => Promise<{ Authorization: string }>, query = '') =>
  http()
    .get(`/api/chapters/reading-progress${query}`)
    .set(await who());

// ------------------------------------------------------------------------------------------------ contract (ajv)

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'chapter.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}
const expectShape = (name: string, body: unknown) => {
  const validate = ajv.getSchema(`https://mish.test/api/chapter.yaml#/components/schemas/${name}`);
  if (validate === undefined) throw new Error(`no schema ${name}`);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
};

// --------------------------------------------------------------------------------------------------------- CH-030

describe('CH-030: a subchapter is read when it was scrolled to its end, never by opening it', () => {
  it('CH-030: opening a subchapter sets only the last one; read:true adds it; read:false never takes one away', async () => {
    await seedChapter('ch-1');
    const empty = await get(bart, 'ch-1');
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ chapterId: 'ch-1', lastSubchapterId: null, readSubchapterIds: [], lastVisited: null });

    const opened = await put(bart, 'ch-1', { subchapterId: 'h2', read: false });
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    expect(opened.body).toMatchObject({ lastSubchapterId: 'h2', readSubchapterIds: [] });
    expectShape('ReadingProgress', opened.body);

    const read = await put(bart, 'ch-1', { subchapterId: 'h2', read: true });
    expect(read.body).toMatchObject({ lastSubchapterId: 'h2', readSubchapterIds: ['h2'] });

    const next = await put(bart, 'ch-1', { subchapterId: 'h3', read: false });
    expect(next.body).toMatchObject({ lastSubchapterId: 'h3', readSubchapterIds: ['h2'] });
    expect((await get(bart, 'ch-1')).body).toMatchObject({ lastSubchapterId: 'h3', readSubchapterIds: ['h2'] });
  });

  it('CH-030: the read ones are a union (a repeat changes nothing) and come back in content order', async () => {
    await seedChapter('ch-1');
    for (const id of ['h3', 'h1', 'h3', 'h1']) await put(bart, 'ch-1', { subchapterId: id, read: true });
    const stored = await reading().findOne({ _id: readingId('bart', 'ch-1') });
    expect(stored?.readSubchapterIds).toEqual(['h3', 'h1']);
    expect((await get(bart, 'ch-1')).body.readSubchapterIds).toEqual(['h1', 'h3']);
  });

  it('CH-030: 20 simultaneous writes of different subchapters lose none, 20 of the same one store it once', async () => {
    const many = Array.from({ length: 20 }, (_, i) => h(`n${i}`, 1, `Podkapitola ${i}`));
    await seedChapter('ch-many', { blocks: many });
    const results = await Promise.all(many.map((b) => put(bart, 'ch-many', { subchapterId: b.id, read: true })));
    expect(results.map((r) => r.status)).toEqual(many.map(() => 200));
    const stored = await reading().findOne({ _id: readingId('bart', 'ch-many') });
    expect([...(stored?.readSubchapterIds ?? [])].sort()).toEqual(many.map((b) => b.id).sort());

    await seedChapter('ch-same');
    const same = await Promise.all(
      Array.from({ length: 20 }, () => put(erik, 'ch-same', { subchapterId: 'h1', read: true })),
    );
    expect(same.map((r) => r.status)).toEqual(same.map(() => 200));
    expect((await reading().findOne({ _id: readingId('erik', 'ch-same') }))?.readSubchapterIds).toEqual(['h1']);
    expect(await reading().countDocuments({ chapterId: 'ch-same' })).toBe(1);
  });

  it('CH-030: at most 500 are stored; above that nothing is added and the answer is still 200', async () => {
    const many = Array.from({ length: MAX_READ_SUBCHAPTERS + 1 }, (_, i) => h(`s${i}`, 1, `Podkapitola ${i}`));
    await seedChapter('ch-1', { blocks: many });
    const filler = many.slice(0, MAX_READ_SUBCHAPTERS).map((b) => b.id);
    await reading().insertOne({
      _id: readingId('bart', 'ch-1'),
      userId: 'bart',
      chapterId: 'ch-1',
      lastSubchapterId: null,
      readSubchapterIds: filler,
      lastVisited: new Date(0),
    });
    const last = many.at(-1)!.id;
    const res = await put(bart, 'ch-1', { subchapterId: last, read: true });
    expect(res.status).toBe(200);
    expect(res.body.lastSubchapterId).toBe(last);
    expect(res.body.readSubchapterIds).toHaveLength(MAX_READ_SUBCHAPTERS);
    expect(res.body.readSubchapterIds).not.toContain(last);
    const stored = await reading().findOne({ _id: readingId('bart', 'ch-1') });
    expect([...(stored?.readSubchapterIds ?? [])].sort()).toEqual([...filler].sort());
    expect(stored?.lastSubchapterId).toBe(last);
  });

  it('CH-030 (#234): ids of subchapters deleted since do not count toward the 500; at the limit a write drops them', async () => {
    await seedChapter('ch-1');
    const gone = Array.from({ length: MAX_READ_SUBCHAPTERS }, (_, i) => `gone-${i}`);
    await reading().insertOne({
      _id: readingId('bart', 'ch-1'),
      userId: 'bart',
      chapterId: 'ch-1',
      lastSubchapterId: null,
      readSubchapterIds: ['h2', ...gone.slice(1)],
      lastVisited: new Date(0),
    });
    const res = await put(bart, 'ch-1', { subchapterId: 'h1', read: true });
    expect(res.status).toBe(200);
    expect(res.body.readSubchapterIds).toEqual(['h1', 'h2']);
    const pruned = await reading().findOne({ _id: readingId('bart', 'ch-1') });
    expect([...(pruned?.readSubchapterIds ?? [])].sort()).toEqual(['h1', 'h2']);
    // Below the limit nothing is pruned (no cost on the common path); the output ignores them anyway.
    await reading().updateOne({ _id: readingId('bart', 'ch-1') }, { $push: { readSubchapterIds: 'gone-x' } });
    const again = await put(bart, 'ch-1', { subchapterId: 'h3', read: true });
    expect(again.body.readSubchapterIds).toEqual(['h1', 'h2', 'h3']);
  });

  it('CH-030: the body is exactly { subchapterId, read }: a missing or foreign key is 400, an id that is not a heading is 422', async () => {
    await seedChapter('ch-1');
    for (const body of [
      { subchapterId: 'h1' },
      { read: true },
      { subchapterId: 'h1', read: true, userId: 'erik' },
      {},
    ]) {
      const res = await put(bart, 'ch-1', body);
      expect([JSON.stringify(body), res.status]).toEqual([JSON.stringify(body), 400]);
    }
    // a paragraph, a level-2 heading, an unknown id: none of them is a subchapter (CH-018)
    for (const id of ['p1', 's1', 'nope']) {
      const res = await put(bart, 'ch-1', { subchapterId: id, read: true });
      expect([id, res.status, res.body.code]).toEqual([id, 422, 'VALIDATION_FAILED']);
      expect(res.body.errors).toEqual([
        expect.objectContaining({ pointer: '/subchapterId', code: 'SUBCHAPTER_NOT_FOUND' }),
      ]);
    }
    expect(await reading().countDocuments({})).toBe(0);
  });
});

// --------------------------------------------------------------------------------------------------------- CH-031

describe('CH-031: the last subchapter is what the reader opens without an anchor', () => {
  it('CH-031: the last subchapter comes back; one deleted from the content since is ignored (null), not an error', async () => {
    await seedChapter('ch-1');
    await put(bart, 'ch-1', { subchapterId: 'h3', read: true });
    expect((await get(bart, 'ch-1')).body.lastSubchapterId).toBe('h3');
    await chapters().updateOne({ _id: 'ch-1' }, { $set: { 'content.blocks': blocks().filter((b) => b.id !== 'h3') } });
    const res = await get(bart, 'ch-1');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ lastSubchapterId: null, readSubchapterIds: [] });
  });
});

// --------------------------------------------------------------------------------------------------------- CH-032

describe('CH-032: the progress is the caller’s own, and only of what the caller may read', () => {
  it('CH-032: another student, a teacher and an admin never see bart’s progress; no route takes a user id', async () => {
    await seedChapter('ch-1');
    await put(bart, 'ch-1', { subchapterId: 'h2', read: true });
    for (const who of [erik, alice, carol]) {
      const own = await get(who, 'ch-1');
      expect(own.body).toEqual({ chapterId: 'ch-1', lastSubchapterId: null, readSubchapterIds: [], lastVisited: null });
      const spoof = await http()
        .get('/api/chapters/ch-1/reading-progress?userId=bart&sub=bart')
        .set(await who());
      expect(spoof.body.lastSubchapterId).toBeNull();
      expect((await list(who)).body).toMatchObject({ total: 0, elements: [] });
    }
    // The only writer of bart's row is bart: erik writing his own progress leaves it as it was.
    await put(erik, 'ch-1', { subchapterId: 'h1', read: true });
    expect((await get(bart, 'ch-1')).body).toMatchObject({ lastSubchapterId: 'h2', readSubchapterIds: ['h2'] });
    for (const route of ['/api/chapters/ch-1/reading-progress/bart', '/api/users/bart/reading-progress']) {
      expect(
        (
          await http()
            .get(route)
            .set(await carol())
        ).status,
      ).toBe(404);
    }
  });

  it('CH-032: a chapter the caller may not read is 404 for GET and PUT, absent from the list and its total (S12)', async () => {
    await seedChapter('ch-draft', { state: 'draft', ownerId: 'alice' });
    await seedChapter('ch-open');
    await put(bart, 'ch-open', { subchapterId: 'h1', read: false });
    // progress that existed from before the chapter went back to a draft
    await reading().insertOne({
      _id: readingId('bart', 'ch-draft'),
      userId: 'bart',
      chapterId: 'ch-draft',
      lastSubchapterId: 'h1',
      readSubchapterIds: ['h1'],
      lastVisited: new Date(),
    });
    expect((await get(bart, 'ch-draft')).status).toBe(404);
    const write = await put(bart, 'ch-draft', { subchapterId: 'h1', read: true });
    expect([write.status, write.body.code]).toEqual([404, 'NOT_FOUND']);
    const missing = await get(bart, 'no-such-chapter');
    expect([missing.status, missing.body.code]).toEqual([404, 'NOT_FOUND']);
    const res = await list(bart);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(1);
    expect((res.body.elements as { chapter: { id: string } }[]).map((e) => e.chapter.id)).toEqual(['ch-open']);
    // a chapter without a valid grant is as hidden as a draft
    await chapters().updateOne({ _id: 'ch-open' }, { $set: { accessGrants: [] } });
    expect((await get(bart, 'ch-open')).status).toBe(404);
    expect((await list(bart)).body).toMatchObject({ total: 0, elements: [] });
    // the owner, a teacher, still reads the draft and so has progress in it
    expect((await put(alice, 'ch-draft', { subchapterId: 'h1', read: false })).status).toBe(200);
    expect((await list(alice)).body.total).toBe(1);
  });

  it('CH-032: the list is newest first, paged, with the subchapter count and only the subchapters that still exist', async () => {
    for (const id of ['a', 'b', 'c']) await seedChapter(id);
    await put(bart, 'a', { subchapterId: 'h1', read: true });
    await put(bart, 'b', { subchapterId: 'h2', read: true });
    await put(bart, 'c', { subchapterId: 'h3', read: false });
    await put(bart, 'a', { subchapterId: 'h2', read: true }); // a is the newest now
    await chapters().updateOne({ _id: 'a' }, { $set: { 'content.blocks': blocks().filter((b) => b.id !== 'h1') } });

    const all = await list(bart);
    expect(all.status).toBe(200);
    expect(all.body.total).toBe(3);
    const rows = all.body.elements as {
      chapter: { id: string };
      progress: { readSubchapterIds: string[]; lastSubchapterId: string | null };
      subchapterCount: number;
    }[];
    expect(rows.map((r) => r.chapter.id)).toEqual(['a', 'c', 'b']);
    expect(rows[0]).toMatchObject({
      subchapterCount: 2,
      progress: { readSubchapterIds: ['h2'], lastSubchapterId: 'h2' },
    });
    expect(rows[1]).toMatchObject({ subchapterCount: 3, progress: { readSubchapterIds: [], lastSubchapterId: 'h3' } });
    expectShape('ReadingChapterPage', all.body);
    expect(rows[0]!.chapter).not.toHaveProperty('content');

    const second = await list(bart, '?size=2&page=1');
    expect(second.body).toMatchObject({ total: 3, page: 1 });
    expect((second.body.elements as { chapter: { id: string } }[]).map((e) => e.chapter.id)).toEqual(['b']);
    expect((await list(bart, '?size=21')).status).toBe(400);
    expect((await list(bart, '?size=0')).status).toBe(400);
    expect((await list(bart, '?page=-1')).status).toBe(400);
  });

  it('CH-032: deleting the chapter deletes its progress with it (same transaction); other chapters keep theirs', async () => {
    await seedChapter('ch-1');
    await seedChapter('ch-2');
    for (const who of [bart, erik]) await put(who, 'ch-1', { subchapterId: 'h1', read: true });
    await put(bart, 'ch-2', { subchapterId: 'h1', read: true });
    const del = await http()
      .delete('/api/chapters/ch-1?version=1')
      .set(await carol());
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    expect(await reading().countDocuments({ chapterId: 'ch-1' })).toBe(0);
    expect(await reading().countDocuments({ chapterId: 'ch-2' })).toBe(1);
  });

  it('CH-032: erase(sub) removes all progress of that user and nobody else’s, and a second call is harmless', async () => {
    await seedChapter('ch-1');
    await seedChapter('ch-2');
    for (const id of ['ch-1', 'ch-2']) await put(bart, id, { subchapterId: 'h1', read: true });
    await put(erik, 'ch-1', { subchapterId: 'h1', read: true });
    const api = app.get(ChaptersPublicApi);
    await api.erase('bart');
    await api.erase('bart');
    expect(await reading().countDocuments({ userId: 'bart' })).toBe(0);
    expect(await reading().countDocuments({ userId: 'erik' })).toBe(1);
    expect((await list(bart)).body.total).toBe(0);
  });

  it('CH-032: anonymous gets 401 on the three operations', async () => {
    await seedChapter('ch-1');
    for (const r of [
      http().get('/api/chapters/reading-progress'),
      http().get('/api/chapters/ch-1/reading-progress'),
      http().put('/api/chapters/ch-1/reading-progress').send({ subchapterId: 'h1', read: true }),
    ]) {
      expect((await r).status).toBe(401);
    }
  });
});

// --------------------------------------------------------------------------------------------------- chapterId (#669)

describe('CH-032 (#669): the caller’s progress of the chapters a page of a listing shows (chapterId)', () => {
  const idsOf = (body: { elements: { chapter: { id: string } }[] }) => body.elements.map((e) => e.chapter.id);
  const ofChapters = (...ids: string[]) => `?size=20&${ids.map((id) => `chapterId=${id}`).join('&')}`;
  const row = (userId: string, chapterId: string, minutesAgo = 0): ReadingDocument => ({
    _id: readingId(userId, chapterId),
    userId,
    chapterId,
    lastSubchapterId: 'h1',
    readSubchapterIds: ['h1'],
    lastVisited: new Date(Date.now() - minutesAgo * 60_000),
  });

  it('CH-032: only the asked chapters, however old the visit; one not started is simply not there', async () => {
    for (let i = 0; i < 25; i++) await seedChapter(`c${i}`);
    await seedChapter('not-started');
    // c24 is the oldest visit: no page of the newest 20 would carry it.
    await reading().insertMany(Array.from({ length: 25 }, (_, i) => row('bart', `c${i}`, i)));
    const res = await list(bart, ofChapters('c24', 'c3', 'not-started', 'no-such'));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.total).toBe(2);
    expect(idsOf(res.body)).toEqual(['c3', 'c24']);
    expectShape('ReadingChapterPage', res.body);
    // One value, a repeated one and an empty one (SRC-012) are what the other listings make of them.
    expect(idsOf((await list(bart, '?chapterId=c7')).body)).toEqual(['c7']);
    expect((await list(bart, '?chapterId=c7&chapterId=c7&chapterId=')).body.total).toBe(1);
  });

  it('CH-032: the subchapter counts follow the current content; a chapter the caller may not read is left out', async () => {
    await seedChapter('changed');
    await seedChapter('draft', { state: 'draft' });
    await seedChapter('no-grant', { grant: false });
    await seedChapter('expired');
    await chapters().updateOne(
      { _id: 'expired' },
      { $set: { 'accessGrants.0.validTo': new Date(Date.now() - 60_000) } },
    );
    await reading().insertMany(['changed', 'draft', 'no-grant', 'expired'].map((id) => row('bart', id)));
    await chapters().updateOne(
      { _id: 'changed' },
      { $set: { 'content.blocks': blocks().filter((b) => b.id !== 'h1') } },
    );
    const res = await list(bart, ofChapters('changed', 'draft', 'no-grant', 'expired'));
    expect(res.body.total).toBe(1);
    expect(res.body.elements[0]).toMatchObject({
      chapter: { id: 'changed' },
      subchapterCount: 2,
      progress: { readSubchapterIds: [] },
    });
  });

  it('CH-032: asking for a chapter never gives another caller’s row: student, teacher and admin get their own only', async () => {
    await seedChapter('ch-1');
    await reading().insertOne(row('bart', 'ch-1'));
    for (const who of [erik, alice, carol]) {
      expect((await list(who, ofChapters('ch-1'))).body).toMatchObject({ total: 0, elements: [] });
      expect((await list(who, `${ofChapters('ch-1')}&userId=bart`)).body.total).toBe(0);
    }
    // An id that looks like another user's row key is just an unknown chapter (or not an id at all).
    expect((await list(erik, '?chapterId=bart%3Ach-1')).status).toBe(400);
    expect((await list(bart, ofChapters('ch-1'))).body.total).toBe(1);
    expect((await http().get('/api/chapters/reading-progress?chapterId=ch-1')).status).toBe(401);
  });

  it('CH-032: at most 20 ids, each a well-formed id, otherwise 400 naming the parameter', async () => {
    const ids = Array.from({ length: 21 }, (_, i) => `c${i}`);
    for (const query of [ofChapters(...ids), '?chapterId=a.b', `?chapterId=${'x'.repeat(65)}`]) {
      const res = await list(bart, query);
      expect([res.status, res.body.code, res.body.errors?.[0]?.parameter]).toEqual([
        400,
        'REQUEST_INVALID',
        'chapterId',
      ]);
    }
    expect((await list(bart, ofChapters(...ids.slice(0, 20)))).status).toBe(200);
  });

  it('CH-032: the rows of the asked chapters are addressed by their keys, not found among all of the student’s', async () => {
    await seedChapter('c1');
    await seedChapter('c2');
    await reading().insertMany(
      ['c1', 'c2', ...Array.from({ length: 500 }, (_, i) => `other-${i}`)].map((id, i) => row('bart', id, i)),
    );
    await t.db.command({ profile: 2 });
    try {
      expect((await list(bart, ofChapters('c1', 'c2'))).body.total).toBe(2);
    } finally {
      await t.db.command({ profile: 0 });
    }
    const profiled = await t.db
      .collection('system.profile')
      .find({ ns: `${t.db.databaseName}.${READING_COLLECTION}`, op: { $in: ['command', 'query'] } })
      .toArray();
    expect(profiled.length).toBeGreaterThan(0);
    // The two rows and their two chapters, not the 502 rows the student has.
    for (const operation of profiled) {
      expect(operation['planSummary']).toContain('_id');
      expect(operation['docsExamined'], JSON.stringify(operation)).toBeLessThanOrEqual(4);
    }
  });
});

// ----------------------------------------------------------------------------------------------------- access by group

describe('CH-032 with CRS-016: access that comes only from a group counts, and stops counting when the membership ends', () => {
  const call = async (
    method: 'get' | 'post' | 'put' | 'delete',
    url: string,
    who: () => Promise<Record<string, string>>,
    body?: unknown,
  ) => {
    const server = http();
    const route = { get: server.get, post: server.post, put: server.put, delete: server.delete }[method].bind(server);
    const req = route(url).set(await who());
    return body === undefined ? req : req.send(body as object);
  };

  it('CH-032: bart reaches a chapter granted only to his group (GET, PUT, list); after he leaves the group: 404 and gone from the list', async () => {
    // alice's groups know users that signed in once
    await call('get', '/api/chapters', bart);
    const group = await call('post', '/api/groups', alice, { name: '1. ročník' });
    expect(group.status, JSON.stringify(group.body)).toBe(201);
    const groupId = group.body.id as string;
    const added = await call('post', `/api/groups/${groupId}/members`, alice, { userIds: ['bart'] });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    await seedChapter('ch-g', { grant: false });
    await chapters().updateOne(
      { _id: 'ch-g' },
      {
        $set: {
          accessGrants: [
            {
              id: 'g-group',
              target: { type: 'group', groupId },
              validFrom: null,
              validTo: null,
              origin: { type: 'direct' },
              creatorId: 'alice',
              created: new Date(),
            },
          ],
        },
      },
    );
    // erik is in no group: nothing of this chapter is his
    expect((await get(erik, 'ch-g')).status).toBe(404);
    expect((await put(erik, 'ch-g', { subchapterId: 'h1', read: true })).status).toBe(404);

    expect((await put(bart, 'ch-g', { subchapterId: 'h2', read: true })).status).toBe(200);
    expect((await get(bart, 'ch-g')).body).toMatchObject({ lastSubchapterId: 'h2', readSubchapterIds: ['h2'] });
    const listed = await list(bart);
    expect(listed.body.total).toBe(1);
    expect((listed.body.elements as { chapter: { id: string } }[]).map((e) => e.chapter.id)).toEqual(['ch-g']);

    const left = await call('delete', `/api/groups/${groupId}/members/bart`, alice);
    expect(left.status, JSON.stringify(left.body)).toBeLessThan(300);
    expect((await get(bart, 'ch-g')).status).toBe(404);
    expect((await put(bart, 'ch-g', { subchapterId: 'h1', read: true })).status).toBe(404);
    expect((await list(bart)).body).toMatchObject({ total: 0, elements: [] });
    // the progress is still stored (he may be let back in), and shows again with the membership
    await call('post', `/api/groups/${groupId}/members`, alice, { userIds: ['bart'] });
    expect((await get(bart, 'ch-g')).body.readSubchapterIds).toEqual(['h2']);
  });
});

// ------------------------------------------------------------------------------------------- index migration, speed

describe('CH-036: learning events of reading (AN-010…AN-012, AN-007, AN-014)', () => {
  const outbox = () => t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);
  const BART_KEY = learnerKey('bart', TEST_LEARNER_KEY);
  async function learning(): Promise<LearningEventData[]> {
    const docs = await outbox().find({ 'envelope.type': 'LearningEventRecorded' }).sort({ createdAt: 1 }).toArray();
    return docs.map((d) => d.envelope.data as LearningEventData);
  }
  const summary = async () => (await learning()).map((d) => `${d.v} ${d.o.t} ${d.o.id}${d.o.p ? `<${d.o.p}` : ''}`);
  /** Moves bart's last visit of ch-1 back by `ms` (the write uses the server's real clock). */
  const backdate = (ms: number) =>
    reading().updateOne({ _id: readingId('bart', 'ch-1') }, [
      { $set: { lastVisited: { $subtract: ['$lastVisited', ms] } } },
    ]);

  beforeEach(() => {
    vi.restoreAllMocks();
    learningSwitch.collect = true;
  });
  afterAll(() => {
    learningSwitch.collect = false;
  });

  it('AN-010: opening a chapter is recorded once per 30 min: again after 10 min or just under 30 min → nothing, past 30 min → again', async () => {
    await seedChapter('ch-1');
    expect((await put(bart, 'ch-1', { subchapterId: 'h1', read: false })).status).toBe(200);
    expect((await put(bart, 'ch-1', { subchapterId: 'h2', read: false })).status).toBe(200);
    expect(await summary()).toEqual(['experienced chapter ch-1']);
    await backdate(10 * 60_000);
    await put(bart, 'ch-1', { subchapterId: 'h3', read: false });
    expect(await summary()).toHaveLength(1);
    // the write sets lastVisited to now, so each step backdates from the latest visit
    await backdate(30 * 60_000 - 2_000);
    await put(bart, 'ch-1', { subchapterId: 'h3', read: false });
    expect(await summary()).toHaveLength(1);
    await backdate(31 * 60_000);
    await put(bart, 'ch-1', { subchapterId: 'h3', read: false });
    expect(await summary()).toEqual(['experienced chapter ch-1', 'experienced chapter ch-1']);
    const [first] = await learning();
    expect(first).toMatchObject({ k: BART_KEY, c: { chapterId: 'ch-1', src: 'server' } });
    // another chapter is its own first visit
    await seedChapter('ch-2');
    await put(bart, 'ch-2', { subchapterId: 'h1', read: false });
    expect((await summary()).at(-1)).toBe('experienced chapter ch-2');
  });

  it('AN-011: a subchapter is completed only when the write really adds it: a repeat or read:false adds nothing', async () => {
    await seedChapter('ch-1');
    await put(bart, 'ch-1', { subchapterId: 'h2', read: false });
    await put(bart, 'ch-1', { subchapterId: 'h2', read: true });
    await put(bart, 'ch-1', { subchapterId: 'h2', read: true });
    await put(bart, 'ch-1', { subchapterId: 'h3', read: false });
    await put(bart, 'ch-1', { subchapterId: 'h1', read: true });
    expect(await summary()).toEqual([
      'experienced chapter ch-1',
      'completed subchapter h2<ch-1',
      'completed subchapter h1<ch-1',
    ]);
  });

  it('AN-011: at the 500 limit nothing is added, so nothing is completed (the answer is still 200)', async () => {
    const many = Array.from({ length: MAX_READ_SUBCHAPTERS + 1 }, (_, i) => h(`n${i}`, 1, `P ${i}`));
    await seedChapter('ch-1', { blocks: many });
    await reading().insertOne({
      _id: readingId('bart', 'ch-1'),
      userId: 'bart',
      chapterId: 'ch-1',
      lastSubchapterId: null,
      readSubchapterIds: many.slice(0, MAX_READ_SUBCHAPTERS).map((b) => b.id),
      lastVisited: new Date(),
    });
    const res = await put(bart, 'ch-1', { subchapterId: `n${MAX_READ_SUBCHAPTERS}`, read: true });
    expect(res.status).toBe(200);
    expect(await summary()).toEqual([]);
  });

  it('AN-010/AN-011 (S8): 10 simultaneous first writes of the same subchapter → one opening and one completion', async () => {
    await seedChapter('ch-1');
    const res = await Promise.all(
      Array.from({ length: 10 }, () => put(bart, 'ch-1', { subchapterId: 'h2', read: true })),
    );
    expect(res.map((r) => r.status)).toEqual(Array<number>(10).fill(200));
    expect((await summary()).sort()).toEqual(['completed subchapter h2<ch-1', 'experienced chapter ch-1']);
  });

  it('AN-012: a teacher reading their chapter, an admin and a student who is also teacher or admin record nothing', async () => {
    await seedChapter('ch-1');
    for (const who of [alice, carol, () => as('dana', ['student', 'teacher']), () => as('eve', ['student', 'admin'])]) {
      expect((await put(who, 'ch-1', { subchapterId: 'h1', read: true })).status).toBe(200);
    }
    expect(await outbox().countDocuments()).toBe(0);
    await put(erik, 'ch-1', { subchapterId: 'h1', read: true });
    expect(await summary()).toEqual(['experienced chapter ch-1', 'completed subchapter h1<ch-1']);
  });

  it('AN-007: with analytics.collect off nothing is recorded; the progress is written as before', async () => {
    learningSwitch.collect = false;
    await seedChapter('ch-1');
    const res = await put(bart, 'ch-1', { subchapterId: 'h2', read: true });
    expect(res.body).toMatchObject({ lastSubchapterId: 'h2', readSubchapterIds: ['h2'] });
    expect(await outbox().countDocuments()).toBe(0);
  });

  it('AN-014: the write fails after its first event was written → neither the progress nor any event exists', async () => {
    await seedChapter('ch-1');
    const publisher = app.get(LearningEventPublisher);
    const original = publisher.record.bind(publisher);
    // The opening goes through untouched; the completion fails after its own write. Only if both records and the row
    // share one transaction does the opening go back too.
    vi.spyOn(publisher, 'record')
      .mockImplementationOnce(original)
      .mockImplementationOnce(async (...args) => {
        await original(...args);
        throw new Error('injected failure after the event');
      });
    expect((await put(bart, 'ch-1', { subchapterId: 'h2', read: true })).status).toBe(500);
    expect(await reading().countDocuments()).toBe(0);
    expect(await outbox().countDocuments()).toBe(0);
  });

  it('AN-001: the records carry the pseudonym, never the subject; the answer of the operation is unchanged', async () => {
    await seedChapter('ch-1');
    const res = await put(bart, 'ch-1', { subchapterId: 'h2', read: true });
    expect(Object.keys(res.body).sort()).toEqual(['chapterId', 'lastSubchapterId', 'lastVisited', 'readSubchapterIds']);
    expectShape('ReadingProgress', res.body);
    const docs = await outbox().find().toArray();
    expect(docs).toHaveLength(2);
    expect(JSON.stringify(docs)).not.toContain('bart');
    expect(docs.every((d) => d.envelope.aggregate.id === BART_KEY)).toBe(true);
  });
});

describe('AN-6: the counts of "Moje studium" come from the caller\'s own reading progress (ReadingSummarySource)', () => {
  const principal = (sub: string) => ({ sub, roles: new Set(['student' as const]) });
  const counts = (sub: string) => app.get(ReadingSummarySource).readingCounts(principal(sub));

  it('AN-6: all subchapters read = completed; some read or only opened = in progress; nothing stored = zero', async () => {
    for (const id of ['done', 'half', 'opened', 'untouched']) await seedChapter(id);
    for (const s of ['h1', 'h2', 'h3']) await put(bart, 'done', { subchapterId: s, read: true });
    await put(bart, 'half', { subchapterId: 'h1', read: true });
    await put(bart, 'opened', { subchapterId: 'h2', read: false });
    expect(await counts('bart')).toEqual({ inProgress: 2, completed: 1 });
    expect(await counts('erik')).toEqual({ inProgress: 0, completed: 0 });
  });

  it("AN-6 (AN-030): only the caller's rows count, another student's progress never does", async () => {
    await seedChapter('ch-1');
    for (const s of ['h1', 'h2', 'h3']) await put(erik, 'ch-1', { subchapterId: s, read: true });
    await put(bart, 'ch-1', { subchapterId: 'h1', read: true });
    expect(await counts('bart')).toEqual({ inProgress: 1, completed: 0 });
    expect(await counts('erik')).toEqual({ inProgress: 0, completed: 1 });
  });

  it('AN-6 (CH-032): a chapter the caller may not read any more is not counted, in progress or completed', async () => {
    await seedChapter('ch-open');
    await seedChapter('ch-gone');
    for (const s of ['h1', 'h2', 'h3']) await put(bart, 'ch-gone', { subchapterId: s, read: true });
    await put(bart, 'ch-open', { subchapterId: 'h1', read: true });
    await chapters().updateOne({ _id: 'ch-gone' }, { $set: { state: 'draft', accessGrants: [] } });
    expect(await counts('bart')).toEqual({ inProgress: 1, completed: 0 });
  });

  it('AN-6 (CH-032): subchapters deleted from the content since are ignored: the rest read is completed', async () => {
    await seedChapter('ch-1');
    await put(bart, 'ch-1', { subchapterId: 'h1', read: true });
    await put(bart, 'ch-1', { subchapterId: 'h2', read: true });
    expect(await counts('bart')).toEqual({ inProgress: 1, completed: 0 });
    await chapters().updateOne({ _id: 'ch-1' }, { $set: { 'content.blocks': blocks().filter((b) => b.id !== 'h3') } });
    expect(await counts('bart')).toEqual({ inProgress: 0, completed: 1 });
    // h3 was read before it was deleted: the stored id stays, but it is neither needed nor counted as read
    await reading().updateOne({ _id: readingId('bart', 'ch-1') }, { $addToSet: { readSubchapterIds: 'h3' } });
    expect(await counts('bart')).toEqual({ inProgress: 0, completed: 1 });
    await chapters().updateOne({ _id: 'ch-1' }, { $set: { 'content.blocks': blocks().filter((b) => b.id !== 'h1') } });
    expect(await counts('bart')).toEqual({ inProgress: 0, completed: 1 });
  });

  it('AN-6: a chapter without subchapters has nothing to complete and is not counted', async () => {
    await seedChapter('ch-flat', { blocks: [para('p0', 'jen text')] });
    await reading().insertOne({
      _id: readingId('bart', 'ch-flat'),
      userId: 'bart',
      chapterId: 'ch-flat',
      lastSubchapterId: null,
      readSubchapterIds: [],
      lastVisited: new Date(),
    });
    expect(await counts('bart')).toEqual({ inProgress: 0, completed: 0 });
  });
});

describe('chapter_reading storage', () => {
  it('the migration creates { userId, lastVisited } and { chapterId } indexes; a second run applies nothing', async () => {
    const db = await testDatabase(inject('mongoUrl'));
    try {
      expect(await runMigrations({ url: db.url })).toContain('20261201000400-chapter-reading-indexes.cjs');
      const names = (await db.db.collection(READING_COLLECTION).indexes()).map((i) => i.name);
      expect(names).toEqual(expect.arrayContaining(['userId_lastVisited', 'chapterId']));
      expect(await runMigrations({ url: db.url })).toEqual([]);
    } finally {
      await db.close();
    }
  });

  it('the list query is served by the { userId, lastVisited } index (no collection scan)', async () => {
    const plan = await reading().find({ userId: 'bart' }).sort({ lastVisited: -1, _id: 1 }).explain('queryPlanner');
    expect(JSON.stringify(plan.queryPlanner.winningPlan)).toContain('userId_lastVisited');
  });

  it('R56: a progress write is one short call: p95 of 40 writes stays under 100 ms (scaled on a slow runner)', async () => {
    await seedChapter('ch-1');
    const headers = await bart();
    const times: number[] = [];
    for (let i = 0; i < 40; i++) {
      const started = performance.now();
      const res = await http()
        .put('/api/chapters/ch-1/reading-progress')
        .set(headers)
        .send({ subchapterId: i % 2 === 0 ? 'h1' : 'h2', read: i % 3 === 0 });
      times.push(performance.now() - started);
      expect(res.status).toBe(200);
    }
    times.sort((a, b) => a - b);
    expect(times[Math.floor(times.length * 0.95) - 1]).toBeLessThan(ciMs(100));
  });
});
