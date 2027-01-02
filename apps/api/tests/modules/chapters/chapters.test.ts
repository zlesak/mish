import 'reflect-metadata';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO } from '@mish/service-kit';
import { loseCommitAnswer, repeatAfterLostCommit } from '../../lost-commit';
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
  cellCases,
  DomainEventPublisher,
  loadMatrix,
  OUTBOX_COLLECTION,
  requiredRoles,
  ServiceKitModule,
  type CellCase,
  type OutboxDocument,
  type Principal,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { defaultFlagValues } from '@mish/flags';
import { FlagsModule } from '../../../src/modules/flags';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { accessGrantFilter, grantApplies } from '../../../src/modules/chapters/access';
import {
  CHAPTERS_COLLECTION,
  type AccessGrantDocument,
  type ChapterDocument,
} from '../../../src/modules/chapters/chapter';
import { ChaptersService } from '../../../src/modules/chapters/chapters.service';
import { isTooLarge } from '../../../src/modules/chapters/chapter-store';
import { collaboratorCheck } from '../../../src/modules/chapters/collaborators.controller';
import { CHAPTER_NAMES_LIMIT, ChaptersModule, ChaptersPublicApi } from '../../../src/modules/chapters/index';
import { CourseChapterDirectory } from '../../../src/modules/courses';
import { ImagesService } from '../../../src/modules/chapters/images';
import type { ChapterImageDocument } from '../../../src/modules/chapters/images/image';
import { ModelsPublicApi, type ModelAreas, type PublishedModelRef } from '../../../src/modules/models';
import { ChapterTextSearch, OwnerDirectory } from '../../../src/modules/chapters/ports';
import { READING_COLLECTION, type ReadingDocument } from '../../../src/modules/chapters/reading/reading';
import { ReadingService } from '../../../src/modules/chapters/reading/reading.service';
import {
  CHAPTER_VERSIONS_COLLECTION,
  type ChapterVersionDocument,
} from '../../../src/modules/chapters/versions/version';
import { areaIdOf, modelAreas } from '../../shared/areas.fixture';
import {
  AUTHORS,
  AUTHORS_ASCENDING,
  EMPTY_AFTER_FOLDING,
  HITS,
  MISSES,
  SEARCHED_NAME,
} from '../../shared/name-queries';

// The chapters module end to end on a Testcontainers Mongo replica set (M2-5 Done): CH and CRS rules, access by the
// matrix (D5, D7, R35) in detail *and* list, content sanitized on every write (T-B7-01), versions (CH-023, R36), events
// in the outbox in the write's transaction, the 2 MiB body limit, every matrix cell over HTTP, contract shapes.

// ---------------------------------------------------------------------------------------------------------------- setup

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();

/** Fake of the models module (M2-4's ModelsPublicApi): id → name, published, areas. */
interface FakeModel {
  name: string;
  published: boolean;
  areas: ModelAreas;
}
const models = new Map<string, FakeModel>();
/** `during`: runs once inside the next getAreas (a content save awaits it between the guard and its transaction). */
const areasHook: { during?: (() => Promise<void>) | undefined } = {};
const fakeModels: ModelsPublicApi = {
  getModelForQuiz: async () => null,
  getPublishedModels: async (ids) => {
    const out: PublishedModelRef[] = [];
    for (const id of new Set(ids)) {
      const m = models.get(id);
      if (m?.published) out.push({ id, name: m.name, version: 1 });
    }
    return out;
  },
  getAreas: async (id) => {
    const during = areasHook.during;
    areasHook.during = undefined;
    await during?.();
    return models.get(id)?.areas ?? null;
  },
  findModelIdsByName: async (q) =>
    q.trim() === ''
      ? []
      : [...models.entries()].filter(([, m]) => m.name.toLowerCase().includes(q.toLowerCase())).map(([id]) => id),
  getPictureIds: async () => new Map(),
  getModelNames: async (ids) =>
    new Map(ids.flatMap((id) => (models.has(id) ? [[id, models.get(id)!.name] as const] : []))),
};
/** `during`: runs once inside the next isTeacher (putChapterCollaborator awaits it between the guard and its write). */
const owners: { allow: boolean; during?: () => Promise<void> } = { allow: true };
const fakeOwners: OwnerDirectory = {
  isTeacher: async () => {
    const during = owners.during;
    owners.during = undefined;
    await during?.();
    return owners.allow;
  },
  displayNames: async () => new Map(),
  profiles: async () => new Map(),
};

/**
 * The `search` port (R26) as the app gets it from search's global SearchIndexModule: here a fake whose hits the test
 * sets (`textHits`), so these tests see exactly what `chapters` does with the ids. The real index: search.test.ts.
 */
const textHits = { ids: [] as string[], queries: [] as string[] };
@Global()
@Module({
  providers: [
    {
      provide: ChapterTextSearch,
      useValue: {
        matchChapterIds: async (q: string) => (textHits.queries.push(q), textHits.ids),
      } satisfies ChapterTextSearch,
    },
  ],
  exports: [ChapterTextSearch],
})
class FakeTextSearchModule {}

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
      FakeTextSearchModule,
      // The Moodle import route sits behind the `chapters.moodle-import` flag (M2-11): FEATURE_FLAGS must exist.
      FlagsModule.forRoot(defaultFlagValues()),
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModels)
    .overrideProvider(OwnerDirectory)
    .useValue(fakeOwners)
    .compile();
  // The app's own Express settings and body limits (configureApp), so the 2 MiB limit under test is the real one.
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  models.clear();
  models.set('m-pub', { name: 'Lebka', published: true, areas: modelAreas({ t1: ['#ff0000'] }) });
  models.set('m-pub2', { name: 'Femur', published: true, areas: {} });
  models.set('m-draft', { name: 'Pánev koncept', published: false, areas: {} });
  owners.allow = true;
  owners.during = undefined;
  areasHook.during = undefined;
  textHits.ids = [];
  textHits.queries = [];
  for (const c of [
    CHAPTERS_COLLECTION,
    OUTBOX_COLLECTION,
    'kit_idempotency',
    READING_COLLECTION,
    CHAPTER_VERSIONS_COLLECTION,
    'chapters_courses',
    'chapters_groups',
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const alice = () => auth('alice', ['teacher']);
const dana = () => auth('dana', ['teacher']);
const bart = () => auth('bart', ['student']);
const carol = () => auth('carol', ['admin']);
const bearer = async (sub: string, roles: string[], claims: Record<string, unknown>) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles, claims })}`,
});
const chapters = () => t.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);
const outbox = () => t.db.collection<OutboxDocument>(OUTBOX_COLLECTION);
/** Events of a chapter, ordered by the chapter version they carry, then by type (the outbox itself has no order). */
const eventsOf = async (id: string) =>
  (await outbox().find({ 'envelope.aggregate.id': id }).toArray())
    .map((d) => d.envelope)
    .sort(
      (a, b) =>
        (a.data as { version: number }).version - (b.data as { version: number }).version ||
        a.type.localeCompare(b.type),
    );

// Content builders.
const para = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, level: number, text: string) => ({ id, type: 'header', data: { text, level } });
const content = (...blocks: unknown[]) => ({ blocks });
const basic = () =>
  content(para('p1', 'Lebka je kostra hlavy.'), h('h1', 1, 'Mozkovna'), para('p2', 'Text podkapitoly.'));
const input = (over: Record<string, unknown> = {}) => ({
  name: 'Lebka',
  description: 'Popis',
  content: basic(),
  mainModelId: 'm-pub',
  subchapterModels: [],
  ...over,
});

async function create(over: Record<string, unknown> = {}, who = alice) {
  const res = await http()
    .post('/api/chapters')
    .set(await who())
    .send(input(over));
  return res;
}
async function createId(over: Record<string, unknown> = {}, who = alice): Promise<string> {
  const res = await create(over, who);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
async function publish(id: string, version = 1, who = alice) {
  return http()
    .post(`/api/chapters/${id}/publish`)
    .set(await who())
    .send({ version, access: { audience: 'all-authenticated' } });
}

// ------------------------------------------------------------------------------------------------------ contract (ajv)

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'chapter.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}
const expectShape = (ref: string, body: unknown) => {
  const validate = ajv.getSchema(`https://mish.test/api/${ref}`);
  if (validate === undefined) throw new Error(`no schema ${ref}`);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
};
const S = (name: string) => `chapter.yaml#/components/schemas/${name}`;
const PROBLEM = 'common.yaml#/components/schemas/Problem';

// --------------------------------------------------------------------------------------------------- create and read

describe('create and read (CH-006, CH-011, CH-013, CH-014, CH-017, CH-021)', () => {
  it('CH-006/CH-021: server id, caller is author and owner, draft, version 1, trimmed name; Location', async () => {
    const res = await create({ id: 'x', name: '  Mozek ', creatorId: 'someone-else', state: 'published' });
    expect(res.status).toBe(201);
    expect(res.body.id).not.toBe('x');
    expect(res.headers['location']).toBe(`/api/chapters/${res.body.id}`);
    expect(res.body).toMatchObject({ name: 'Mozek', creatorId: 'alice', ownerId: 'alice', state: 'draft', version: 1 });
    expect(res.body.content).toBeUndefined();
    expectShape(S('QuickChapter'), res.body);
  });

  it('CH-011/CH-013: detail carries content and model ids, never models or quizzes', async () => {
    const id = await createId({ subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }] });
    const res = await http()
      .get(`/api/chapters/${id}`)
      .set(await alice());
    expect(res.status).toBe(200);
    expect(res.body.modelIds).toEqual(['m-pub', 'm-pub2']);
    expect(res.body.subchapterModels).toEqual([{ headingBlockId: 'h1', modelId: 'm-pub2' }]);
    expect(res.body).not.toHaveProperty('models');
    expect(res.body).not.toHaveProperty('quizzes');
    expectShape(S('Chapter'), res.body);
    const stored = await chapters().findOne({ _id: id });
    expect(Object.keys(stored!).sort()).not.toContain('models');
  });

  it('CH-017: main model first, then distinct subchapter models in document order', async () => {
    const doc = content(
      h('a', 1, 'A'),
      para('pa', 'x'),
      h('b', 1, 'B'),
      para('pb', 'y'),
      h('c', 1, 'C'),
      para('pc', 'z'),
    );
    const id = await createId({
      content: doc,
      // listed out of document order on purpose
      subchapterModels: [
        { headingBlockId: 'c', modelId: 'm-pub' },
        { headingBlockId: 'b', modelId: 'm-pub2' },
        { headingBlockId: 'a', modelId: 'm-pub2' },
      ],
    });
    expect((await chapters().findOne({ _id: id }))!.modelIds).toEqual(['m-pub', 'm-pub2']);
  });

  it('CH-014: the list has no content; getChapterSummary is the list shape', async () => {
    const id = await createId();
    const list = await http()
      .get('/api/chapters')
      .set(await alice());
    expect(list.status).toBe(200);
    expect(list.body.elements[0]).not.toHaveProperty('content');
    expectShape(S('QuickChapterPage'), list.body);
    const summary = await http()
      .get(`/api/chapters/${id}/summary`)
      .set(await alice());
    expect(summary.status).toBe(200);
    expect(summary.body).not.toHaveProperty('content');
    expectShape(S('QuickChapter'), summary.body);
  });

  it('CH-012: malformed id → 400, unknown id → 404', async () => {
    expect(
      (
        await http()
          .get('/api/chapters/a%20b')
          .set(await alice())
      ).status,
    ).toBe(400);
    const missing = await http()
      .get('/api/chapters/nope')
      .set(await alice());
    expect(missing.status).toBe(404);
    expectShape(PROBLEM, missing.body);
  });
});

// ------------------------------------------------------------------------------------------------- validation rules

describe('createChapter with Idempotency-Key (#524)', () => {
  it('a repeat returns the first chapter and creates no second one', async () => {
    const send = async () =>
      http()
        .post('/api/chapters')
        .set(await alice())
        .set('Idempotency-Key', 'chapter-key-1')
        .send(input());
    const first = await send();
    const again = await send();
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await chapters().countDocuments()).toBe(1);
  });

  it('a chapter whose commit is not answered is not created a second time by the repeat (#737)', async () => {
    const commit = loseCommitAnswer(
      app.get<MongoClient>(KIT_MONGO),
      async () => (await chapters().countDocuments()) > 0,
    );
    const send = async () =>
      http()
        .post('/api/chapters')
        .set(await alice())
        .set('Idempotency-Key', 'lost-commit-chapter')
        .send(input());
    try {
      expect((await send()).status).toBe(503);
      expect(commit.lost()).toBe(true);
      const again = await send();
      expect(await chapters().countDocuments()).toBe(1);
      expect(again.status).toBe(409);
      expect(again.body.code).toBe('REQUEST_ALREADY_DONE');
      expect(again.body.params).toEqual({ id: (await chapters().findOne({}))!._id });
    } finally {
      commit.restore();
    }
  });
});

describe('restoreChapterVersion with Idempotency-Key (#737)', () => {
  it('a restore whose commit is not answered is not applied a second time', async () => {
    const id = await createId();
    const saved = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send(input({ name: 'Lebka 2', version: 1 }));
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    const made = await repeatAfterLostCommit(
      app.get<MongoClient>(KIT_MONGO),
      async () => (await chapters().findOne({ _id: id }))?.version === 3,
      async () =>
        http()
          .post(`/api/chapters/${id}/versions/1/restore?version=2`)
          .set(await alice())
          .set('Idempotency-Key', 'lost-commit-restore'),
    );
    expect(made).toBe(id);
    expect((await chapters().findOne({ _id: id }))?.version).toBe(3);
  });
});

describe('validation on save (CH-001, CH-003, CH-004, CH-005, CH-015, CH-018, CH-029, T-B7-05)', () => {
  const codes = (body: { errors?: { code: string; pointer?: string }[] }) => (body.errors ?? []).map((e) => e.code);

  it('CH-001: a blank name is 422 CHAPTER_TITLE_EMPTY, an empty one 400', async () => {
    const blank = await create({ name: '   ' });
    expect(blank.status).toBe(422);
    expect(blank.body.code).toBe('VALIDATION_FAILED');
    expect(codes(blank.body)).toEqual(['CHAPTER_TITLE_EMPTY']);
    expect((await create({ name: '' })).status).toBe(400);
  });

  it('CH-003: a document without text is 422 (content check error), nothing stored', async () => {
    for (const doc of [content(), content(para('p', ''))]) {
      const res = await create({ content: doc });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('CONTENT_INVALID');
      expect(codes(res.body)).toContain('CHAPTER_CONTENT_EMPTY');
    }
    expect(await chapters().countDocuments()).toBe(0);
  });

  it('CH-004: missing or empty mainModelId → 400', async () => {
    expect((await create({ mainModelId: undefined })).status).toBe(400);
    expect((await create({ mainModelId: '' })).status).toBe(400);
  });

  it('CH-002 (v1: content is an object): missing content → 400, a string → 422 CONTENT_INVALID', async () => {
    expect((await create({ content: undefined })).status).toBe(400);
    const text = await create({ content: ' ' });
    expect([text.status, text.body.code]).toEqual([422, 'CONTENT_INVALID']);
  });

  it('CH-005: a model that does not exist → 422 MODEL_NOT_FOUND with pointers, nothing stored', async () => {
    const res = await create({ mainModelId: 'gone', subchapterModels: [{ headingBlockId: 'h1', modelId: 'gone2' }] });
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([
      { pointer: '/mainModelId', code: 'MODEL_NOT_FOUND' },
      { pointer: '/subchapterModels/0/modelId', code: 'MODEL_NOT_FOUND' },
    ]);
    expect(await chapters().countDocuments()).toBe(0);
  });

  it('CH-015: a subchapter model on a paragraph or a level-2 heading, or twice on one heading → 422', async () => {
    const doc = content(h('h1', 1, 'A'), h('h2', 2, 'B'), para('p3', 'text'));
    const onPara = await create({ content: doc, subchapterModels: [{ headingBlockId: 'p3', modelId: 'm-pub' }] });
    expect(codes(onPara.body)).toEqual(['SUBCHAPTER_HEADING_INVALID']);
    const onH2 = await create({ content: doc, subchapterModels: [{ headingBlockId: 'h2', modelId: 'm-pub' }] });
    expect(codes(onH2.body)).toEqual(['SUBCHAPTER_HEADING_INVALID']);
    const twice = await create({
      content: doc,
      subchapterModels: [
        { headingBlockId: 'h1', modelId: 'm-pub' },
        { headingBlockId: 'h1', modelId: 'm-pub2' },
      ],
    });
    expect(twice.status).toBe(422);
    expect(twice.body.errors).toEqual([
      { pointer: '/subchapterModels/1/headingBlockId', code: 'SUBCHAPTER_HEADING_DUPLICATE' },
    ]);
  });

  it('CH-018: a heading without id is CONTENT_INVALID with a pointer to the block', async () => {
    const res = await create({ content: content(para('p1', 'x'), { type: 'header', data: { text: 'A', level: 1 } }) });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CONTENT_INVALID');
    expect(res.body.errors[0].pointer).toBe('/content/blocks/1/id');
    expectShape(PROBLEM, res.body);
  });

  it('R33: an unknown block type is CONTENT_INVALID at /content/blocks/<i>', async () => {
    const res = await create({ content: content(para('p1', 'x'), { id: 'l1', type: 'linkTool', data: {} }) });
    expect(res.status).toBe(422);
    expect(res.body.errors[0]).toMatchObject({
      pointer: '/content/blocks/1/type',
      params: { reason: 'unknown-block-type' },
    });
  });

  it('CH-029: 21 distinct models → 422 CHAPTER_TOO_MANY_MODELS, 20 headings with one model → stored', async () => {
    const blocks: unknown[] = [];
    const subs: { headingBlockId: string; modelId: string }[] = [];
    for (let i = 0; i < 20; i++) {
      blocks.push(h(`h${i}`, 1, `H${i}`), para(`p${i}`, 'text'));
      models.set(`m${i}`, { name: `M${i}`, published: true, areas: {} });
      subs.push({ headingBlockId: `h${i}`, modelId: `m${i}` });
    }
    const tooMany = await create({ content: content(...blocks), subchapterModels: subs });
    expect(tooMany.status).toBe(422);
    expect(tooMany.body.errors).toEqual([
      { pointer: '/subchapterModels', code: 'CHAPTER_TOO_MANY_MODELS', params: { max: 20 } },
    ]);
    expect(await chapters().countDocuments()).toBe(0);
    const same = subs.map((s) => ({ ...s, modelId: 'm0' }));
    expect((await create({ content: content(...blocks), subchapterModels: same })).status).toBe(201);
    // exactly 20 distinct (main + 19) is still fine
    const twenty = subs.slice(0, 19);
    expect((await create({ content: content(...blocks), subchapterModels: twenty })).status).toBe(201);
  });

  it('T-B7-05/#49: an area link to an area the chapter’s models do not have blocks saving', async () => {
    const link = (color: string) =>
      `<mark class="texture-link" data-model-id="m-pub" data-texture-id="t1" data-area-id="${areaIdOf(color)}">lebka</mark>`;
    const bad = await create({ content: content(para('p1', `Viz ${link('#00ff00')}.`)) });
    expect(bad.status).toBe(422);
    expect(bad.body.errors).toEqual([
      {
        pointer: '/content/blocks/0',
        code: 'AREA_LINK_MISSING',
        params: { text: 'lebka', modelId: 'm-pub', textureId: 't1', areaId: areaIdOf('#00ff00') },
      },
    ]);
    expect((await create({ content: content(para('p1', `Viz ${link('#ff0000')}.`)) })).status).toBe(201);
  });
});

// ----------------------------------------------------------------------------------------------- sanitizing (T-B7-01)

describe('content is sanitized on every write (T-B7-01, R34)', () => {
  const xss = 'Kost <img src=x onerror=alert(1)><b onclick="alert(2)">tučně</b><a href="javascript:alert(3)">odkaz</a>';

  it('create: the stored paragraph has no onerror, onclick, img or javascript:', async () => {
    const id = await createId({ content: content(para('p1', xss)) });
    const stored = JSON.stringify((await chapters().findOne({ _id: id }))!.content);
    expect(stored).not.toMatch(/onerror|onclick|<img|javascript:/i);
    expect(stored).toContain('<b>tučně</b>');
  });

  it('update: the stored paragraph has no onerror either (mutant: update without parseContent)', async () => {
    const id = await createId();
    const res = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input({ content: content(para('p1', '<img src=x onerror=alert(1)>Lebka')) }), version: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const stored = JSON.stringify((await chapters().findOne({ _id: id }))!.content);
    expect(stored).not.toMatch(/onerror|<img/i);
    expect(JSON.stringify(res.body.content)).not.toMatch(/onerror/i);
  });

  it('a link without a scheme to another server keeps only its text; a relative link stays (#373)', async () => {
    const links =
      '<a href="//evil.example">a</a> <a href="/\\evil.example">b</a> <a href=" \\\\EVIL.example ">c</a> <a href="/chapters/x">d</a>';
    const id = await createId({ content: content(para('p1', links)) });
    const stored = (await chapters().findOne({ _id: id }))!.content as { blocks: { data: { text: string } }[] };
    expect(stored.blocks[0]!.data.text).toBe('a b c <a href="/chapters/x">d</a>');
  });
});

// ----------------------------------------------------------------------------------------------- update and versions

describe('update, versions and delete (CH-007, CH-009, CH-010, CH-016, CH-023, R36)', () => {
  it('CH-007: author, owner and created survive an update whatever the client sends; version +1', async () => {
    const id = await createId();
    const before = (await chapters().findOne({ _id: id }))!;
    const res = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        ...input({ name: 'Lebka 2' }),
        version: 1,
        creatorId: 'x',
        ownerId: 'x',
        created: '2020-01-01T00:00:00Z',
      });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Lebka 2', creatorId: 'alice', ownerId: 'alice', version: 2 });
    expect(res.body.created).toBe(before.created.toISOString());
    expectShape(S('Chapter'), res.body);
  });

  it('CH-016: renaming and moving the heading keeps its subchapter model', async () => {
    const id = await createId({ subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }] });
    const moved = content(h('h1', 1, 'Mozkovna zepředu'), para('p2', 'Text.'), para('p1', 'Úvod přesunutý.'));
    const res = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        ...input({ content: moved, subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }] }),
        version: 1,
      });
    expect(res.status).toBe(200);
    expect(res.body.subchapterModels).toEqual([{ headingBlockId: 'h1', modelId: 'm-pub2' }]);
  });

  it('CH-023: a save over a stale version → 409 VERSION_CONFLICT with currentVersion, content unchanged', async () => {
    const id = await createId();
    const a = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input({ name: 'A' }), version: 1 });
    expect(a.status).toBe(200);
    const b = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input({ name: 'B' }), version: 1 });
    expect(b.status).toBe(409);
    expect(b.body).toMatchObject({ code: 'VERSION_CONFLICT', params: { currentVersion: 2 } });
    expectShape(PROBLEM, b.body);
    expect((await chapters().findOne({ _id: id }))!.name).toBe('A');
  });

  it('CH-023: two concurrent saves of the same version → exactly one wins', async () => {
    const id = await createId();
    const headers = await alice();
    const results = await Promise.all(
      ['A', 'B', 'C'].map((name) =>
        http()
          .put(`/api/chapters/${id}`)
          .set(headers)
          .send({ ...input({ name }), version: 1 }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect((await chapters().findOne({ _id: id }))!.version).toBe(2);
  });

  it('R36: DELETE with a stale version → 409 and nothing deleted; with the current one → 204 and ChapterDeleted', async () => {
    const id = await createId({ subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }] });
    await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input(), version: 1 });
    const stale = await http()
      .delete(`/api/chapters/${id}?version=1`)
      .set(await alice());
    expect(stale.status).toBe(409);
    expect(stale.body.params).toEqual({ currentVersion: 2, savedBySelf: true });
    expect(await chapters().countDocuments({ _id: id })).toBe(1);
    expect(
      (
        await http()
          .delete(`/api/chapters/${id}`)
          .set(await alice())
      ).status,
    ).toBe(400);
    const ok = await http()
      .delete(`/api/chapters/${id}?version=2`)
      .set(await alice());
    expect(ok.status).toBe(204);
    expect(await chapters().countDocuments({ _id: id })).toBe(0);
    const deleted = (await eventsOf(id)).filter((e) => e.type === 'ChapterDeleted');
    // CH-009 + tombstone: last modelIds, version = last + 1 (docs/events.md)
    expect(deleted.map((e) => e.data)).toEqual([{ chapterId: id, modelIds: ['m-pub'], version: 3 }]);
  });

  it('CH-010: deleting a chapter that does not exist → 404, no event', async () => {
    expect(
      (
        await http()
          .delete('/api/chapters/gone?version=1')
          .set(await alice())
      ).status,
    ).toBe(404);
    expect(await outbox().countDocuments()).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------------------ events

describe('events in the outbox, in the write’s transaction (AS-03, docs/events.md)', () => {
  it('create emits ChapterCreated and ChapterModelsChanged with ids, never content', async () => {
    const id = await createId();
    const events = await eventsOf(id);
    expect(events.map((e) => [e.type, e.version])).toEqual([
      ['ChapterCreated', 1],
      ['ChapterModelsChanged', 1],
    ]);
    expect(events[0]!.data).toEqual({ chapterId: id, name: 'Lebka', state: 'draft', version: 1 });
    expect(events[1]!.data).toEqual({ chapterId: id, name: 'Lebka', state: 'draft', version: 1, modelIds: ['m-pub'] });
    expect(JSON.stringify(events)).not.toContain('kostra hlavy');
  });

  it('ChapterModelsChanged carries the new modelIds after every change of models; not when only text changes', async () => {
    const id = await createId();
    await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input({ subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }] }), version: 1 });
    await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        ...input({
          content: content(para('p1', 'Jiný text.'), h('h1', 1, 'M'), para('p2', 'x')),
          subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }],
        }),
        version: 2,
      });
    const changes = (await eventsOf(id)).filter((e) => e.type === 'ChapterModelsChanged').map((e) => e.data);
    expect(changes).toEqual([
      { chapterId: id, name: 'Lebka', state: 'draft', version: 1, modelIds: ['m-pub'] },
      { chapterId: id, name: 'Lebka', state: 'draft', version: 2, modelIds: ['m-pub', 'm-pub2'] },
    ]);
    expect(
      (await eventsOf(id))
        .filter((e) => e.type === 'ChapterUpdated')
        .map((e) => (e.data as { version: number }).version),
    ).toEqual([2, 3]);
  });

  it('a rolled-back write leaves no event and no chapter', async () => {
    const publisher = app.get(DomainEventPublisher);
    const original = publisher.publish.bind(publisher);
    let calls = 0;
    const spy = vi.spyOn(publisher, 'publish').mockImplementation(async (session, event) => {
      calls++;
      const written = await original(session, event);
      if (calls === 2) throw new Error('boom after the first event was written');
      return written;
    });
    try {
      const res = await create();
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(2);
    expect(await outbox().countDocuments()).toBe(0);
    expect(await chapters().countDocuments()).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------------------- publishing

describe('publishing (#47, D5, CRS-013, CH-022)', () => {
  it('a model in draft → 422 MODEL_NOT_PUBLISHED with names (null for a model that is gone); nothing changes', async () => {
    const id = await createId({
      subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-draft' }],
    });
    const res = await publish(id);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'MODEL_NOT_PUBLISHED',
      params: { models: [{ id: 'm-draft', name: 'Pánev koncept' }] },
    });
    expectShape(PROBLEM, res.body);
    models.delete('m-draft');
    const gone = await publish(id);
    expect(gone.status).toBe(422);
    // the model's areas are gone too, so the check of area links runs first and passes (no links); then publication
    expect(gone.body.params).toEqual({ models: [{ id: 'm-draft', name: null }] });
    const stored = (await chapters().findOne({ _id: id }))!;
    expect([stored.state, stored.version, stored.accessGrants.length]).toEqual(['draft', 1, 0]);
  });

  it('warnings do not block: 200 with the warnings for the dialog (CH-022 link text, subchapter without model)', async () => {
    const id = await createId({
      content: content(para('p1', 'Viz <a href="https://example.org">zde</a>.'), h('h1', 1, 'M'), para('p2', 'x')),
    });
    const res = await publish(id);
    expect(res.status).toBe(200);
    expect(res.body.chapter).toMatchObject({ state: 'published', version: 2 });
    expect(res.body.warnings).toEqual(
      expect.arrayContaining([
        { code: 'LINK_TEXT_NOT_DESCRIPTIVE', blockId: 'p1', params: { text: 'zde' } },
        { code: 'SUBCHAPTER_WITHOUT_MODEL', blockId: 'h1', params: { title: 'M' } },
      ]),
    );
    expectShape(S('ChapterPublication'), res.body);
    // The outbox does not order events of one transaction (docs/events.md: consumers compare versions).
    const published = (await eventsOf(id)).filter((e) => (e.data as { version: number }).version === 2);
    expect(published.map((e) => e.type).sort()).toEqual(['ChapterModelsChanged', 'ChapterPublished', 'ChapterUpdated']);
    expect(published.find((e) => e.type === 'ChapterModelsChanged')!.data).toMatchObject({ state: 'published' });
  });

  it('CRS-013: publishing for all signed-in creates one grant; unpublish keeps it; republish adds none', async () => {
    const id = await createId();
    expect((await publish(id, 1)).status).toBe(200);
    expect(
      (
        await http()
          .get(`/api/chapters/${id}`)
          .set(await bart())
      ).status,
    ).toBe(200);
    const un = await http()
      .post(`/api/chapters/${id}/unpublish`)
      .set(await alice())
      .send({ version: 2 });
    expect(un.status).toBe(200);
    expect(un.body.state).toBe('draft');
    expect(
      (
        await http()
          .get(`/api/chapters/${id}`)
          .set(await bart())
      ).status,
    ).toBe(404);
    expect((await publish(id, 3)).status).toBe(200);
    const grants = (await chapters().findOne({ _id: id }))!.accessGrants;
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({
      target: { type: 'all-authenticated' },
      origin: { type: 'direct' },
      validFrom: null,
      validTo: null,
    });
  });

  it('publishing an already published chapter keeps it (no new version, no event); a stale version is 409', async () => {
    const id = await createId();
    await publish(id, 1);
    const n = await outbox().countDocuments();
    const again = await publish(id, 2);
    expect(again.status).toBe(200);
    expect(again.body.chapter.version).toBe(2);
    expect(await outbox().countDocuments()).toBe(n);
    expect((await publish(id, 1)).status).toBe(409);
  });

  it('a published chapter saved with a draft model → 422 MODEL_NOT_PUBLISHED; a draft chapter may use it', async () => {
    const id = await createId();
    await publish(id, 1);
    const res = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input({ subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-draft' }] }), version: 2 });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('MODEL_NOT_PUBLISHED');
    expect((await create({ subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-draft' }] })).status).toBe(201);
  });
});

// ----------------------------------------------------------------------------------------- access (CRS, D7, R35)

async function seedGrants(id: string, grants: Partial<AccessGrantDocument>[]) {
  await chapters().updateOne(
    { _id: id },
    {
      $set: {
        accessGrants: grants.map((g, i) => ({
          id: `g${i}`,
          target: { type: 'all-authenticated' },
          validFrom: null,
          validTo: null,
          origin: { type: 'direct' },
          creatorId: 'alice',
          created: new Date(),
          ...g,
        })) as AccessGrantDocument[],
      },
    },
  );
}

describe('read access: detail and list agree (CRS-001, CRS-002, CRS-003, D7, R35)', () => {
  let draft: string;
  let published: string;
  let ungranted: string;
  let forBart: string;
  let forDana: string;
  beforeEach(async () => {
    draft = await createId({ name: 'Koncept' });
    published = await createId({ name: 'Publikovaná' });
    await publish(published);
    ungranted = await createId({ name: 'Bez zpřístupnění' });
    await publish(ungranted);
    await seedGrants(ungranted, []);
    forBart = await createId({ name: 'Pro Barta' });
    await publish(forBart);
    await seedGrants(forBart, [{ target: { type: 'user', userId: 'bart' } }]);
    forDana = await createId({ name: 'Pro Danu' }, dana);
    await publish(forDana, 1, dana);
    await seedGrants(forDana, [{ target: { type: 'user', userId: 'dana' } }]);
  });

  const listIds = async (headers: Record<string, string>, query = '') => {
    const res = await http().get(`/api/chapters?size=100${query}`).set(headers);
    expect(res.status).toBe(200);
    return { ids: (res.body.elements as { id: string }[]).map((e) => e.id).sort(), total: res.body.total as number };
  };

  it('student: draft and ungranted → 404 like a missing chapter; granted → 200', async () => {
    const headers = await bart();
    const statuses = async (id: string) => [
      (await http().get(`/api/chapters/${id}`).set(headers)).status,
      (await http().get(`/api/chapters/${id}/summary`).set(headers)).status,
    ];
    expect(await statuses(draft)).toEqual([404, 404]);
    expect(await statuses(ungranted)).toEqual([404, 404]);
    expect(await statuses(forDana)).toEqual([404, 404]);
    expect(await statuses(published)).toEqual([200, 200]);
    expect(await statuses(forBart)).toEqual([200, 200]);
    const d = await http().get(`/api/chapters/${draft}`).set(headers);
    const m = await http().get('/api/chapters/missing').set(headers);
    expect({ ...d.body, instance: undefined }).toEqual({ ...m.body, instance: undefined });
  });

  it('student list: only published + granted, also in total (mutant: access filter only in the detail)', async () => {
    expect(await listIds(await bart())).toEqual({ ids: [published, forBart].sort(), total: 2 });
    // state=draft is empty for a student (the draft does not exist for him), not an error
    expect(await listIds(await bart(), '&state=draft')).toEqual({ ids: [], total: 0 });
  });

  it('R35: every teacher sees every chapter, drafts of others included; admin too', async () => {
    const all = [draft, published, ungranted, forBart, forDana].sort();
    expect(await listIds(await dana())).toEqual({ ids: all, total: 5 });
    expect(await listIds(await carol())).toEqual({ ids: all, total: 5 });
    expect(
      (
        await http()
          .get(`/api/chapters/${draft}`)
          .set(await dana())
      ).status,
    ).toBe(200);
    expect(
      (
        await http()
          .get(`/api/chapters/${draft}`)
          .set(await carol())
      ).status,
    ).toBe(200);
  });

  it('D1: another teacher reads but cannot edit, publish or delete (403); admin can', async () => {
    const put = await http()
      .put(`/api/chapters/${draft}`)
      .set(await dana())
      .send({ ...input({ name: 'X' }), version: 1 });
    expect(put.status).toBe(403);
    expect((await publish(draft, 1, dana)).status).toBe(403);
    expect(
      (
        await http()
          .delete(`/api/chapters/${draft}?version=1`)
          .set(await dana())
      ).status,
    ).toBe(403);
    expect((await publish(draft, 1, carol)).status).toBe(200);
  });

  it('CRS-003: a grant applies only inside [validFrom, validTo], bounds included', async () => {
    const now = Date.now();
    const at = (ms: number) => new Date(now + ms);
    const cases: [Partial<AccessGrantDocument>, boolean][] = [
      [{ validFrom: at(60_000) }, false],
      [{ validFrom: at(-60_000) }, true],
      [{ validTo: at(-60_000) }, false],
      [{ validTo: at(60_000) }, true],
      [{ validFrom: at(-60_000), validTo: at(60_000) }, true],
    ];
    for (const [grant, visible] of cases) {
      await seedGrants(forBart, [{ target: { type: 'user', userId: 'bart' }, ...grant }]);
      const detail = (
        await http()
          .get(`/api/chapters/${forBart}`)
          .set(await bart())
      ).status;
      const listed = (await listIds(await bart())).ids.includes(forBart);
      expect([detail, listed], JSON.stringify(grant)).toEqual([visible ? 200 : 404, visible]);
    }
  });

  it('CRS-002: a group grant never applies in v1 M2 (no groups module; fail closed)', async () => {
    await seedGrants(forBart, [{ target: { type: 'group', groupId: 'G' } }]);
    expect(
      (
        await http()
          .get(`/api/chapters/${forBart}`)
          .set(await bart())
      ).status,
    ).toBe(404);
    expect((await listIds(await bart())).ids).not.toContain(forBart);
  });

  it('public API filterReadable uses the same access as the list (R26)', async () => {
    const api = app.get(ChaptersPublicApi);
    const student: Principal = { sub: 'bart', roles: new Set(['student']) };
    const teacher: Principal = { sub: 'dana', roles: new Set(['student', 'teacher']) };
    const ids = [draft, published, ungranted, forBart, forDana, 'missing', published];
    expect(await api.filterReadable(student, ids)).toEqual([published, forBart]);
    expect(await api.filterReadable(teacher, ids)).toEqual([draft, published, ungranted, forBart, forDana]);
    const indexed: string[] = [];
    for await (const c of api.iterateChaptersForIndex()) indexed.push(c.id);
    expect(indexed.sort()).toEqual([draft, published, ungranted, forBart, forDana].sort());
  });
});

// -------------------------------------------------------------------------------------------------- list filters

describe('listChapters filters (#91)', () => {
  it('name/searchText substring, state, ownerId, modelId, modelName, updated range, sort and total', async () => {
    const a = await createId({ name: 'Lebka zepředu' });
    const b = await createId({ name: 'Pánev', subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }] });
    const c = await createId({ name: 'lebka zezadu' }, dana);
    await publish(a);
    const ids = async (q: string) =>
      (
        (
          await http()
            .get(`/api/chapters?${q}`)
            .set(await alice())
        ).body.elements as { id: string }[]
      ).map((e) => e.id);
    expect(await ids('name=LEBKA&sortBy=name')).toEqual([a, c]);
    expect(await ids('searchText=lebka&sortBy=name&sortDir=desc')).toEqual([c, a]);
    expect(await ids('name=(.*')).toEqual([]);
    expect(await ids('state=published')).toEqual([a]);
    expect(await ids('ownerId=dana')).toEqual([c]);
    expect(await ids('modelId=m-pub2')).toEqual([b]);
    expect(await ids('modelName=femur')).toEqual([b]);
    expect(await ids('modelName=nic')).toEqual([]);
    expect(await ids(`updatedFrom=${encodeURIComponent(new Date(Date.now() + 60_000).toISOString())}`)).toEqual([]);
    const page = await http()
      .get('/api/chapters?size=2&page=1&sortBy=created')
      .set(await alice());
    expect(page.body).toMatchObject({ total: 3, page: 1 });
    expect(page.body.elements).toHaveLength(1);
    expect(
      (
        await http()
          .get('/api/chapters?sortBy=content')
          .set(await alice())
      ).status,
    ).toBe(400);
    expect(
      (
        await http()
          .get('/api/chapters?size=101')
          .set(await alice())
      ).status,
    ).toBe(400);
  });

  it('SRC-021 (#253): repeated creatorId and modelId are an OR within the filter, AND across filters, at most 20', async () => {
    const a = await createId({ name: 'A alice' });
    const b = await createId({
      name: 'B alice femur',
      subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }],
    });
    const c = await createId({ name: 'C dana' }, dana);
    const get = async (q: string) =>
      http()
        .get(`/api/chapters?sortBy=name&${q}`)
        .set(await alice());
    const ids = async (q: string) => ((await get(q)).body.elements as { id: string }[]).map((e) => e.id);
    expect(await ids('creatorId=alice')).toEqual([a, b]);
    expect(await ids('creatorId=alice&creatorId=dana')).toEqual([a, b, c]);
    expect(await ids('creatorId=dana&creatorId=nobody')).toEqual([c]);
    expect(await ids('modelId=m-pub&modelId=m-pub2')).toEqual([a, b, c]);
    expect(await ids('modelId=m-pub2&creatorId=alice&creatorId=dana')).toEqual([b]);
    expect(await ids('creatorId=')).toEqual([a, b, c]);
    const many = Array.from({ length: 21 }, (_, i) => `creatorId=u${i}`).join('&');
    const refused = await get(many);
    expect(refused.status).toBe(400);
    expect(refused.body.errors[0]).toMatchObject({ parameter: 'creatorId' });
    expect((await get(Array.from({ length: 20 }, (_, i) => `modelId=m${i}`).join('&'))).status).toBe(200);
  });
});

describe('listChapters: names are searched and sorted by the folded key (SRC-008, #733)', () => {
  const ids = async (query: Record<string, string>) => {
    const res = await http()
      .get('/api/chapters')
      .query({ sortBy: 'name', ...query })
      .set(await alice());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return (res.body.elements as { id: string }[]).map((e) => e.id);
  };

  it('name, searchText and creatorName: without diacritics, any case and spacing, literally', async () => {
    const ondrej = () => bearer('ondrej', ['teacher'], { name: SEARCHED_NAME });
    const found = await createId({ name: SEARCHED_NAME }, ondrej);
    const other = await createId({ name: 'Pánev' });
    for (const param of ['name', 'searchText', 'creatorName']) {
      for (const q of HITS) expect(await ids({ [param]: q }), `${param}=${q}`).toEqual([found]);
      for (const q of MISSES) expect(await ids({ [param]: q }), `${param}=${q}`).toEqual([]);
      for (const q of EMPTY_AFTER_FOLDING) expect(await ids({ [param]: q }), `${param}=${q}`).toEqual([other, found]);
    }
    for (const q of EMPTY_AFTER_FOLDING) expect(await ids({ modelName: q }), q).toEqual([other, found]);
    const listed = await http()
      .get('/api/chapters')
      .set(await alice());
    expect(JSON.stringify(listed.body)).not.toMatch(/nameKey|creatorNameKey/);
  });

  it('sortBy=creatorName orders the authors without regard to diacritics and case', async () => {
    for (const [i, name] of AUTHORS.entries())
      await createId({ name: 'Kapitola' }, () => bearer(`autor-${i}`, ['teacher'], { name }));
    for (const sortDir of ['asc', 'desc']) {
      const res = await http()
        .get('/api/chapters')
        .query({ sortBy: 'creatorName', sortDir })
        .set(await alice());
      const names = (res.body.elements as { creatorName: string }[]).map((e) => e.creatorName);
      expect(sortDir === 'asc' ? names : names.reverse()).toEqual(AUTHORS_ASCENDING);
    }
  });

  it('a query of the maximum length is accepted even when folding makes it longer', async () => {
    expect(await ids({ name: '한'.repeat(200) })).toEqual([]);
    const res = await http()
      .get('/api/chapters')
      .query({ name: 'a'.repeat(201) })
      .set(await alice());
    expect(res.status).toBe(400);
  });

  it('the key follows an edit and a restore of a version', async () => {
    const id = await createId({ name: 'Srdeční' });
    const renamed = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input({ name: 'Plíce' }), version: 1 });
    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(await ids({ name: 'plice' })).toEqual([id]);
    expect(await ids({ name: 'srdecni' })).toEqual([]);
    const restored = await http()
      .post(`/api/chapters/${id}/versions/1/restore?version=2`)
      .set(await alice());
    expect(restored.status, JSON.stringify(restored.body)).toBe(200);
    expect(await ids({ name: 'srdecni' })).toEqual([id]);
    expect(await ids({ name: 'plice' })).toEqual([]);
  });

  it('names that fold alike keep one order across pages; accented names sort next to their letters', async () => {
    const same = [];
    for (const name of ['Šrám', 'sram', 'SRAM', 'šrám']) same.push(await createId({ name }));
    const c = await createId({ name: 'Cévy' });
    const cc = await createId({ name: 'Čelo' });
    const d = await createId({ name: 'Dáseň' });
    for (const sortDir of ['asc', 'desc']) {
      const all = await ids({ sortDir });
      const paged: string[] = [];
      for (let page = 0; page < 7; page++) paged.push(...(await ids({ sortDir, size: '1', page: String(page) })));
      expect(paged).toEqual(all);
      const asc = sortDir === 'asc' ? all : [...all].reverse();
      expect(asc).toEqual([cc, c, d, ...[...same].sort()]);
    }
  });
});

describe('listChapters?searchText with the search index (R26, SRC-007, M2-9)', () => {
  const ids = async (q: string, who = alice) =>
    (
      (
        await http()
          .get(`/api/chapters?${q}`)
          .set(await who())
      ).body.elements as { id: string }[]
    ).map((e) => e.id);

  it('SRC-007: the name contains the text OR the index matched the content; the trimmed text goes to search', async () => {
    const byName = await createId({ name: 'Mozek' });
    const byContent = await createId({ name: 'Lebka' });
    await createId({ name: 'Pánev' });
    textHits.ids = [byContent, 'no-such-chapter'];
    expect(await ids('searchText=%20%20mozek%20&sortBy=name')).toEqual([byContent, byName]);
    expect(textHits.queries).toEqual(['mozek']);
  });

  it('SRC-007: the other filters still apply to content hits (owner, name AND searchText)', async () => {
    const mine = await createId({ name: 'Lebka' });
    const danas = await createId({ name: 'Lebka' }, dana);
    textHits.ids = [mine, danas];
    expect(await ids('searchText=mozek&ownerId=dana')).toEqual([danas]);
    expect(await ids('searchText=mozek&name=pánev')).toEqual([]);
  });

  it('a student never gets a draft or an ungranted chapter that the index matched (access filter of the list)', async () => {
    const draft = await createId({ name: 'Koncept' });
    const pub = await createId({ name: 'Veřejná' });
    await publish(pub);
    const ungranted = await createId({ name: 'Bez zpřístupnění' });
    await publish(ungranted);
    await chapters().updateOne({ _id: ungranted }, { $set: { accessGrants: [] } });
    textHits.ids = [draft, pub, ungranted];
    const res = await http()
      .get('/api/chapters?searchText=mozek')
      .set(await bart());
    expect(res.body.total).toBe(1);
    expect((res.body.elements as { id: string }[]).map((e) => e.id)).toEqual([pub]);
  });

  it('a blank searchText is no filter and does not ask the index (SRC-012)', async () => {
    await createId();
    expect(await ids('searchText=%20%20')).toHaveLength(1);
    expect(textHits.queries).toEqual([]);
  });
});

// --------------------------------------------------------------------------------------------- owner change (#113)

describe('changeChapterOwner (#113, D6, R32)', () => {
  it('admin hands a chapter to a known teacher: only ownerId changes, audited owner-changed', async () => {
    const id = await createId();
    const res = await http()
      .put(`/api/chapters/${id}/owner`)
      .set(await carol())
      .send({ ownerId: 'dana', version: 1 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ownerId: 'dana', creatorId: 'alice', version: 2 });
    expect((await eventsOf(id)).at(-1)!.type).toBe('ChapterUpdated');
    expect(
      log
        .lines()
        .some(
          (l) =>
            l['event.dataset'] === 'mish.audit' && l['event.action'] === 'owner-changed' && l['mish.entity.id'] === id,
        ),
    ).toBe(true);
    // the new owner may now edit, the old one not (D1)
    const put = async (who: () => Promise<Record<string, string>>) =>
      http()
        .put(`/api/chapters/${id}`)
        .set(await who())
        .send({ ...input(), version: 2 });
    expect((await put(alice)).status).toBe(403);
    expect((await put(dana)).status).toBe(200);
  });

  it('a sub that is not a known teacher → 422 OWNER_NOT_TEACHER, nothing changes', async () => {
    owners.allow = false;
    const id = await createId();
    const res = await http()
      .put(`/api/chapters/${id}/owner`)
      .set(await carol())
      .send({ ownerId: 'bart', version: 1 });
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }]);
    expect((await chapters().findOne({ _id: id }))!.ownerId).toBe('alice');
  });
});

// ------------------------------------------------------------------------------------------ access grants (#119)

describe('access grants over the API (#119, CRS-002, CRS-003, CRS-005)', () => {
  it('owner adds a user grant; the student then reads the chapter; list shows it as active; delete removes it', async () => {
    const id = await createId();
    await publish(id);
    await seedGrants(id, []);
    const created = await http()
      .post(`/api/chapters/${id}/access-grants`)
      .set(await alice())
      .send({ target: { type: 'user', userId: 'bart' }, validFrom: null, validTo: '2999-01-01T00:00:00Z' });
    expect(created.status).toBe(201);
    expect(created.headers['location']).toBe(`/api/chapters/${id}/access-grants/${created.body.id}`);
    expect(created.body).toMatchObject({ chapterId: id, active: true, origin: { type: 'direct' }, creatorId: 'alice' });
    expectShape(S('ChapterAccessGrant'), created.body);
    expect(
      (
        await http()
          .get(`/api/chapters/${id}`)
          .set(await bart())
      ).status,
    ).toBe(200);
    const list = await http()
      .get(`/api/chapters/${id}/access-grants`)
      .set(await alice());
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    const del = await http()
      .delete(`/api/chapters/${id}/access-grants/${created.body.id}`)
      .set(await alice());
    expect(del.status).toBe(204);
    expect(
      (
        await http()
          .get(`/api/chapters/${id}`)
          .set(await bart())
      ).status,
    ).toBe(404);
    expect(
      (
        await http()
          .delete(`/api/chapters/${id}/access-grants/${created.body.id}`)
          .set(await alice())
      ).status,
    ).toBe(404);
  });

  it('a group grant → 422 GROUP_NOT_FOUND; validTo before validFrom → 422; user without userId → 422', async () => {
    const id = await createId();
    const post = async (body: object) =>
      http()
        .post(`/api/chapters/${id}/access-grants`)
        .set(await alice())
        .send(body);
    const group = await post({ target: { type: 'group', groupId: 'G' } });
    expect([group.status, group.body.errors]).toEqual([422, [{ pointer: '/target/groupId', code: 'GROUP_NOT_FOUND' }]]);
    const interval = await post({
      target: { type: 'all-authenticated' },
      validFrom: '2027-02-01T08:00:00Z',
      validTo: '2027-02-01T07:59:00Z',
    });
    expect([interval.status, interval.body.errors[0].code]).toEqual([422, 'ACCESS_GRANT_INTERVAL_INVALID']);
    expect((await post({ target: { type: 'user' } })).status).toBe(422);
    expect((await post({ target: { type: 'everyone' } })).status).toBe(400);
    expect((await chapters().findOne({ _id: id }))!.accessGrants).toEqual([]);
  });

  it('CRS-005: an inherited grant cannot be deleted at the chapter (409 GRANT_INHERITED)', async () => {
    const id = await createId();
    await seedGrants(id, [{ id: 'gc', origin: { type: 'course', courseId: 'K' } } as Partial<AccessGrantDocument>]);
    const res = await http()
      .delete(`/api/chapters/${id}/access-grants/gc`)
      .set(await alice());
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'GRANT_INHERITED', params: { courseId: 'K' } });
  });

  it('another teacher cannot manage grants of a chapter she does not own (403); admin can', async () => {
    const id = await createId();
    expect(
      (
        await http()
          .get(`/api/chapters/${id}/access-grants`)
          .set(await dana())
      ).status,
    ).toBe(403);
    expect(
      (
        await http()
          .get(`/api/chapters/${id}/access-grants`)
          .set(await carol())
      ).status,
    ).toBe(200);
  });
});

// --------------------------------------------------------------------------------------------- body limit (T-B7-04)

describe('chapter write limits: 2 MiB request = stored document (T-B7-04, R58, V11-6)', () => {
  // Text only; images (stored as files, a pasted data URL converted first) are in images/images.test.ts.
  const code = (id: string, chars: number) => ({ id, type: 'code', data: { code: 'x'.repeat(chars) } });

  it('a 1.9 MB chapter is accepted (the kit default of 100 kB would be 413)', async () => {
    const blocks = Array.from({ length: 38 }, (_, i) => code(`c${i}`, 49_000));
    const res = await create({ content: content(para('p1', 'Lebka'), ...blocks) });
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(201);
  });

  it('V11-6: a 2.2 MB request → 413 before it is parsed (the request is as large as the stored document), nothing stored', async () => {
    const blocks = Array.from({ length: 45 }, (_, i) => code(`c${i}`, 49_000));
    const res = await create({ content: content(para('p1', 'Lebka'), ...blocks) });
    expect(res.status).toBe(413);
    expect(await chapters().countDocuments()).toBe(0);
  });

  it('a request over 16 MiB → 413 as well (the old limit is not a way around the new one)', async () => {
    const blocks = Array.from({ length: 345 }, (_, i) => code(`c${i}`, 49_000));
    const res = await create({ content: content(para('p1', 'Lebka'), ...blocks) });
    expect(res.status).toBe(413);
    expect(await chapters().countDocuments()).toBe(0);
  });
});

// --------------------------------------------------------------------------------------------- generated matrix cells

const CHAPTER_OPS = [
  'listChapters',
  'getChapter',
  'getChapterSummary',
  'createChapter',
  'updateChapter',
  'deleteChapter',
  'publishChapter',
  'unpublishChapter',
  'changeChapterOwner',
  'listChapterAccessGrants',
  'createChapterAccessGrant',
  'deleteChapterAccessGrant',
  // V11-4 (R56, CH-030…032): reading progress. `chapter-readable` / `not-chapter-readable` are complementary: they are the
  // loader's one answer to "may this caller read the chapter" (the matrix's getChapter decision).
  'listChapterReadingProgress',
  'getChapterReadingProgress',
  'updateChapterReadingProgress',
  // PV-13 (CH-044): the version history and restore, the owner's and the admin's.
  'listChapterVersions',
  'getChapterVersion',
  'restoreChapterVersion',
  'setChapterVersionLabel',
  // ADR 0010 (#393, CRS-034): the collaborators, the owner's and the admin's; a co-author reads them (O6, #394).
  'listChapterCollaborators',
  'putChapterCollaborator',
  'deleteChapterCollaborator',
  // CRS-049 (#1062): asked before a removal, by those who may remove.
  'getChapterCollaboratorImpact',
  // CH-070 (#1060): asked about linked chapters by teachers and the admin.
  'getChapterLinkReach',
  // CH-078 (#1056): the public sample's mark; its public reads are in public-sample.test.ts (no matrix cell).
  'getChapterPublicSample',
  'setChapterPublicSample',
  'deleteChapterPublicSample',
];
/** Covered by images/images.test.ts (V11-5, R58). */
const IMAGE_OPS = new Set(['uploadChapterImage', 'getChapterImage']);
const IMAGE_ACTIONS = new Set(['chapter.upload-image', 'chapter.read-image', 'chapter.read-image-hidden']);
const cases = CHAPTER_OPS.flatMap((op) =>
  cellCases(matrix, op, {
    complementary: [
      ['published', 'draft'],
      ['chapter-readable', 'not-chapter-readable'],
      // ADR 0010 R106 (#394): a case is a co-author only when its cell needs it (the default is "no right").
      ['not-chapter-editor', 'chapter-editor'],
    ],
  }),
);
const READING_OPS = new Set([
  'listChapterReadingProgress',
  'getChapterReadingProgress',
  'updateChapterReadingProgress',
]);
const VERSION_OPS = new Set([
  'listChapterVersions',
  'getChapterVersion',
  'restoreChapterVersion',
  'setChapterVersionLabel',
]);

/** Seeds chapter ch-1 with the case's facts (owner, state, grant "all signed-in users", chapter owner). */
async function seedCase(c: CellCase, sub: string): Promise<void> {
  const facts = c.resource(sub);
  const conditions = facts.conditions ?? {};
  if (READING_OPS.has(c.operationId)) return seedReadingCase(c, sub, conditions['chapter-readable'] === true);
  const owned = facts.ownerId === sub || conditions['chapter-owner'] === true;
  const now = new Date();
  await chapters().insertOne({
    _id: 'ch-1',
    name: 'Lebka',
    nameKey: 'lebka',
    creatorNameKey: '',
    description: null,
    content: basic() as never,
    mainModelId: 'm-pub',
    subchapterModels: [],
    modelIds: ['m-pub'],
    state: conditions['published'] === true ? 'published' : 'draft',
    ownerId: owned ? sub : 'someone-else',
    creatorId: owned ? sub : 'someone-else',
    creatorName: null,
    created: now,
    updated: now,
    version: 1,
    // CH-039 (PV-8): ch-1 has one broken area link in the stored projection the hasIssues list reads.
    issueCount: c.action === 'chapter.list-issues' ? 1 : 0,
    // ADR 0010 R106: `chapter-editor` = the caller is a co-author (right `edit`); otherwise ch-1 has a `share` one.
    collaborators:
      conditions['chapter-editor'] === true ? [{ userId: sub, right: 'edit' }] : [{ userId: 'eva', right: 'share' }],
    accessGrants: [
      ...(conditions['access-grant'] === true
        ? [
            {
              id: 'g-all',
              target: { type: 'all-authenticated' as const },
              validFrom: null,
              validTo: null,
              origin: { type: 'direct' as const },
              creatorId: 'x',
              created: now,
            },
          ]
        : []),
      {
        id: 'g-1',
        target: { type: 'user', userId: 'nobody' },
        validFrom: null,
        validTo: null,
        origin: { type: 'direct' },
        creatorId: 'x',
        created: now,
      },
    ],
  });
  if (VERSION_OPS.has(c.operationId)) {
    // PV-13: ch-1 at version 2 with version 1 in its history (restored over ?version=2).
    await chapters().updateOne({ _id: 'ch-1' }, { $set: { version: 2 } });
    await t.db.collection<ChapterVersionDocument>(CHAPTER_VERSIONS_COLLECTION).insertOne({
      _id: 'ch-1:1',
      chapterId: 'ch-1',
      version: 1,
      name: 'Lebka v1',
      description: null,
      content: basic() as never,
      mainModelId: 'm-pub',
      subchapterModels: [],
      mainAreas: [],
      imageIds: [],
      savedBy: 'someone-else',
      savedAt: now,
      changes: null,
      label: null,
      replacedAt: now,
      expireAt: new Date(now.getTime() + 3600_000),
    });
  }
}

/**
 * Reading progress cells: `chapter-readable` is made true by a chapter published for every signed-in user, false by a
 * draft of someone else (a student does not read it). For a teacher or an admin "not readable" cannot happen to a real
 * chapter (they read every chapter, R35), so the chapter does not exist: the same 404 the cell promises. The caller has
 * progress in the chapter, so the list shows it exactly when the cell allows.
 */
async function seedReadingCase(c: CellCase, sub: string, readable: boolean): Promise<void> {
  const now = new Date();
  if (!readable && c.role !== 'student') return;
  await chapters().insertOne({
    _id: 'ch-1',
    name: 'Lebka',
    nameKey: 'lebka',
    creatorNameKey: '',
    description: null,
    content: basic() as never,
    mainModelId: 'm-pub',
    subchapterModels: [],
    modelIds: ['m-pub'],
    state: readable ? 'published' : 'draft',
    ownerId: 'someone-else',
    creatorId: 'someone-else',
    creatorName: null,
    created: now,
    updated: now,
    version: 1,
    accessGrants: readable
      ? [
          {
            id: 'g-all',
            target: { type: 'all-authenticated' as const },
            validFrom: null,
            validTo: null,
            origin: { type: 'direct' as const },
            creatorId: 'x',
            created: now,
          },
        ]
      : [],
  });
  await t.db.collection<ReadingDocument>(READING_COLLECTION).insertOne({
    _id: `${sub}:ch-1`,
    userId: sub,
    chapterId: 'ch-1',
    lastSubchapterId: 'h1',
    readSubchapterIds: [],
    lastVisited: now,
  });
}

async function callCase(c: CellCase) {
  const sub = `${c.role}-sub`;
  await seedCase(c, sub);
  const headers = await auth(sub, [c.role]);
  const before = await chapters().findOne({ _id: 'ch-1' });
  const base = '/api/chapters/ch-1';
  const res = await (() => {
    switch (c.operationId) {
      case 'listChapters':
        // The cells of chapter.list-issues are the cells of the hasIssues=true filter (CH-039); the others of the plain list.
        return http()
          .get(c.action === 'chapter.list-issues' ? '/api/chapters?hasIssues=true' : '/api/chapters')
          .set(headers);
      case 'getChapter':
        return http().get(base).set(headers);
      case 'getChapterSummary':
        return http().get(`${base}/summary`).set(headers);
      case 'createChapter':
        return http().post('/api/chapters').set(headers).send(input());
      case 'updateChapter':
        return http()
          .put(base)
          .set(headers)
          .send({ ...input(), version: 1 });
      case 'deleteChapter':
        return http().delete(`${base}?version=1`).set(headers);
      case 'publishChapter':
        return http().post(`${base}/publish`).set(headers).send({ version: 1 });
      case 'unpublishChapter':
        return http().post(`${base}/unpublish`).set(headers).send({ version: 1 });
      case 'changeChapterOwner':
        return http().put(`${base}/owner`).set(headers).send({ ownerId: 'dana', version: 1 });
      case 'listChapterAccessGrants':
        return http().get(`${base}/access-grants`).set(headers);
      case 'createChapterAccessGrant':
        return http()
          .post(`${base}/access-grants`)
          .set(headers)
          .send({ target: { type: 'all-authenticated' } });
      case 'deleteChapterAccessGrant':
        return http().delete(`${base}/access-grants/g-1`).set(headers);
      case 'listChapterReadingProgress':
        return http().get('/api/chapters/reading-progress').set(headers);
      case 'getChapterReadingProgress':
        return http().get(`${base}/reading-progress`).set(headers);
      case 'updateChapterReadingProgress':
        return http().put(`${base}/reading-progress`).set(headers).send({ subchapterId: 'h1', read: true });
      case 'listChapterVersions':
        return http().get(`${base}/versions`).set(headers);
      case 'getChapterVersion':
        return http().get(`${base}/versions/1`).set(headers);
      case 'restoreChapterVersion':
        return http().post(`${base}/versions/1/restore?version=2`).set(headers).send();
      case 'setChapterVersionLabel':
        return http().put(`${base}/versions/1/label`).set(headers).send({ label: 'Před zkouškou' });
      case 'listChapterCollaborators':
        return http().get(`${base}/collaborators`).set(headers);
      case 'putChapterCollaborator':
        return http().put(`${base}/collaborators/dana`).set(headers).send({ right: 'share' });
      case 'deleteChapterCollaborator':
        return http().delete(`${base}/collaborators/dana`).set(headers);
      case 'getChapterCollaboratorImpact':
        return http().get(`${base}/collaborators/dana/impact`).set(headers);
      case 'getChapterLinkReach':
        return http().get('/api/chapters/link-reach?chapterId=ch-1&everybody=true').set(headers);
      case 'getChapterPublicSample':
        return http().get(`${base}/public-sample`).set(headers);
      case 'setChapterPublicSample':
        // Only a published chapter can be marked; a refused call must find the chapter as it was seeded.
        return (
          c.expected.allowed
            ? chapters().updateOne({ _id: 'ch-1' }, { $set: { state: 'published' } })
            : Promise.resolve()
        ).then(() => http().put(`${base}/public-sample`).set(headers).send({ version: 1, rightsConfirmed: true }));
      case 'deleteChapterPublicSample':
        return http().delete(`${base}/public-sample`).set(headers);
      default:
        throw new Error(`no call for ${c.operationId}`);
    }
  })();
  return { before, res };
}

describe('chapters: every matrix cell over HTTP (generated)', () => {
  // chapter.list-issues (CH-039, PV-8): the filter lists a broken chapter only where the cell of THIS action allows it;
  // another action of the operation (a teacher reads every chapter, Q10 A) does not widen it, so shadowed cases are
  // checked too.
  it.each(cases.filter((c) => c.action === 'chapter.list-issues').map((c) => [c.name, c] as const))(
    '%s',
    async (_, c) => {
      const { res } = await callCase(c);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const rows = res.body.elements as { id: string; issueCount?: number }[];
      expect(rows.some((e) => e.id === 'ch-1')).toBe(c.expected.allowed);
      expect(res.body.total).toBe(c.expected.allowed ? 1 : 0);
      if (c.expected.allowed) expect(rows[0]!.issueCount).toBe(1);
    },
  );

  it.each(
    cases
      .filter((c) => c.shadowedBy === undefined && c.action !== 'chapter.list-issues')
      .map((c) => [c.name, c] as const),
  )('%s', async (_, c) => {
    const { before, res } = await callCase(c);
    if (c.operationId === 'listChapterReadingProgress') {
      // Same for the list of chapters in progress: the chapter the caller may not read is left out, with its total.
      expect(res.status).toBe(200);
      const ids = (res.body.elements as { chapter: { id: string } }[]).map((e) => e.chapter.id);
      expect(ids.includes('ch-1')).toBe(c.expected.allowed);
      expect(res.body.total).toBe(c.expected.allowed ? 1 : 0);
      return;
    }
    if (c.operationId === 'listChapters') {
      // A list never answers 403: an allowed cell shows ch-1, a denied one leaves it out of elements and total.
      expect(res.status).toBe(200);
      const ids = (res.body.elements as { id: string }[]).map((e) => e.id);
      expect(ids.includes('ch-1')).toBe(c.expected.allowed);
      expect(res.body.total).toBe(c.expected.allowed ? 1 : 0);
      return;
    }
    if (c.expected.allowed) {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    expect(res.status).toBe(c.expected.status);
    const roleGate = requiredRoles(matrix, c.operationId);
    const code =
      roleGate.length > 0 && !roleGate.includes(c.role)
        ? 'ROLE_REQUIRED'
        : c.expected.status === 404
          ? 'NOT_FOUND'
          : 'NOT_PERMITTED';
    expect(res.body.code).toBe(code);
    // A refused call changes nothing (AUTH-011).
    expect(await chapters().findOne({ _id: 'ch-1' })).toEqual(before);
  });

  // chapter.list-issues decides only the hasIssues=true list (CH-039): it never shadows a read cell in the plain list,
  // which answers as getChapter (#374). Those cases stay out of the plain list.
  const listIssuesShadow = (c: CellCase) => c.operationId === 'listChapters' && c.shadowedBy === 'chapter.list-issues';

  it.each(
    cases
      .filter((c) => c.shadowedBy !== undefined && listIssuesShadow(c))
      .map((c) => [`${c.name} (plain list)`, c] as const),
  )('%s', async (_, c) => {
    const { res } = await callCase(c);
    expect(res.status).toBe(200);
    expect((res.body.elements as { id: string }[]).map((e) => e.id)).not.toContain('ch-1');
    expect(res.body.total).toBe(0);
  });

  it.each(
    cases
      .filter((c) => c.shadowedBy !== undefined && c.action !== 'chapter.list-issues' && !listIssuesShadow(c))
      .map((c) => [`${c.name} → allowed by ${c.shadowedBy}`, c] as const),
  )('%s', async (_, c) => {
    const { res } = await callCase(c);
    if (c.operationId === 'listChapters') {
      expect((res.body.elements as { id: string }[]).map((e) => e.id)).toContain('ch-1');
    } else {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
    }
  });

  it('the generated cases cover every chapter operation of the contract that has a route (not planned)', () => {
    const contract = parse(fs.readFileSync(path.join(repoRoot, 'docs/api/chapter.yaml'), 'utf8')) as {
      paths: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string; 'x-mish-public'?: true }>>;
    };
    // x-mish-status: planned = no route yet (ADR 0007); app.test.ts pins that no route serves a planned operation.
    const ids = Object.values(contract.paths).flatMap((p) =>
      Object.values(p)
        .filter((o) => o['x-mish-status'] !== 'planned' && o['x-mish-public'] !== true)
        .map((o) => o.operationId)
        // The image operations have their own generated cells (images/images.test.ts, V11-5).
        .filter((id): id is string => typeof id === 'string' && id !== 'importChapterFromMoodle' && !IMAGE_OPS.has(id)),
    );
    expect([...ids].sort()).toEqual([...CHAPTER_OPS].sort());
  });

  it('covers every cell of chapter.* (without import/search, M2-11/M2-9) and access-grant.manage', () => {
    const covered = new Set(cases.map((c) => `${c.action}/${c.role}`));
    // Actions not served yet (ADR 0007 „Kontrakty dopředu“): no operations (contractGap) or only operations marked
    // x-mish-status: planned in the contract; the implementing item adds their routes and cases here. Every contract
    // file counts: an action of this object may cover an operation of another module (ADR 0008: chapter.read-reach
    // and quiz.read-study-impact are served by analytics.yaml).
    const apiDir = path.join(repoRoot, 'docs/api');
    const planned = new Set(
      fs
        .readdirSync(apiDir)
        .filter((f) => f.endsWith('.yaml'))
        .flatMap((f) => {
          const contract = parse(fs.readFileSync(path.join(apiDir, f), 'utf8')) as {
            paths?: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string }>>;
          };
          return Object.values(contract.paths ?? {}).flatMap((p) =>
            Object.values(p)
              .filter((o) => o['x-mish-status'] === 'planned')
              .map((o) => o.operationId),
          );
        }),
    );
    const served = (a: string) => (matrix.actions.get(a)?.operations ?? []).some((op) => !planned.has(op));
    const actions = [...matrix.actions.keys()].filter(
      (a) =>
        // chapter.read-reach is served by analytics.yaml (AN-5); its generated cells are in analytics/teacher.test.ts.
        ((a.startsWith('chapter.') &&
          a !== 'chapter.import-moodle' &&
          // PV-12: its cells (owner, foreign 403, admin, student) are in import/import-target.test.ts, and so are
          // the co-author's (ADR 0010 R106, #394).
          a !== 'chapter.import-moodle-existing' &&
          a !== 'chapter.import-moodle-existing-collaborator' &&
          a !== 'chapter.read-reach' &&
          !IMAGE_ACTIONS.has(a)) ||
          a === 'access-grant.manage') &&
        served(a),
    );
    expect(actions.length).toBeGreaterThan(10);
    for (const a of actions) for (const r of ['student', 'teacher', 'admin']) expect(covered).toContain(`${a}/${r}`);
  });

  it('anonymous gets 401 on every chapters route (AUTH-017)', async () => {
    for (const r of [
      http().get('/api/chapters'),
      http().post('/api/chapters').send(input()),
      http().get('/api/chapters/ch-1'),
      http().put('/api/chapters/ch-1').send({}),
      http().delete('/api/chapters/ch-1?version=1'),
      http().post('/api/chapters/ch-1/publish').send({ version: 1 }),
      http().get('/api/chapters/ch-1/access-grants'),
      http().get('/api/chapters/link-reach?chapterId=ch-1&everybody=true'),
      http().get('/api/chapters/ch-1/versions'),
      http().get('/api/chapters/ch-1/versions/1'),
      http().post('/api/chapters/ch-1/versions/1/restore?version=1'),
    ]) {
      expect((await r).status).toBe(401);
    }
  });

  it('AUTH-021: a non-owner teacher with a malformed body gets 403, not 400', async () => {
    const id = await createId();
    const res = await http()
      .put(`/api/chapters/${id}`)
      .set(await dana())
      .send({ nonsense: true });
    expect(res.status).toBe(403);
  });
});

// ------------------------------------------------------------------------------------------------- index migration

describe('index migration of the chapters collection (W11 follow-up: indexes of new collections)', () => {
  it('creates the list and access indexes, and a second run applies nothing', async () => {
    const db = await testDatabase(inject('mongoUrl'));
    try {
      const applied = await runMigrations({ url: db.url });
      expect(applied).toContain('20261129000100-chapters-indexes.cjs');
      const names = (await db.db.collection(CHAPTERS_COLLECTION).indexes()).map((i) => i.name);
      expect(names).toEqual(
        expect.arrayContaining([
          'state_nameKey',
          'ownerId_updated',
          'modelIds',
          'updated',
          'created',
          'accessGrants_target',
        ]),
      );
      expect(await runMigrations({ url: db.url })).toEqual([]);
    } finally {
      await db.close();
    }
  });
});

// ======================================================================= Round 2: DEVCR-M2-5 findings as regressions

describe('DEVCR MAJOR-1: the 2 MiB parser only for a verified teacher/admin (T-B7-04, AUTH-021)', () => {
  // Between the kit default (100 kB) and the admitted limit (2 MiB): only the role guard keeps it from being read.
  const huge = (mib: number) => `{"a":"${'x'.repeat(Math.floor(mib * 1024 * 1024))}"}`;

  it('anonymous 17 MiB and 1.5 MiB bodies → 401 (not 413: nothing was read before authentication)', async () => {
    for (const mib of [17, 1.5]) {
      const res = await http().post('/api/chapters').set('Content-Type', 'application/json').send(huge(mib));
      expect([mib, res.status, res.body.code]).toEqual([mib, 401, 'UNAUTHENTICATED']);
    }
  });

  it('a student with a 1.5 MiB body → 403 ROLE_REQUIRED; a forged token → 401', async () => {
    const student = await http()
      .post('/api/chapters')
      .set(await bart())
      .set('Content-Type', 'application/json')
      .send(huge(1.5));
    expect([student.status, student.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    const forged = await http()
      .put('/api/chapters/abc')
      .set('Authorization', `Bearer ${await issuer.forgedToken({ sub: 'alice', roles: ['teacher'] })}`)
      .set('Content-Type', 'application/json')
      .send(huge(1.5));
    expect(forged.status).toBe(401);
  });

  it('an unadmitted body is never parsed (no JSON.parse of a 1.5 MiB body before or after the guard)', async () => {
    const spy = vi.spyOn(JSON, 'parse');
    try {
      await http()
        .post('/api/chapters')
        .set(await bart())
        .set('Content-Type', 'application/json')
        .send(huge(1.5));
      expect(spy.mock.calls.some(([text]) => typeof text === 'string' && text.length > 1024 * 1024)).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('small bodies of unadmitted callers keep the default parser (malformed JSON from a student is still 403)', async () => {
    const res = await http()
      .post('/api/chapters')
      .set(await bart())
      .set('Content-Type', 'application/json')
      .send('{bad');
    expect(res.status).toBe(403);
    const anon = await http().post('/api/chapters').set('Content-Type', 'application/json').send('{"name":"x"}');
    expect(anon.status).toBe(401);
  });
});

describe('DEVCR MINOR-1: publish checks exactly the version it publishes (#47)', () => {
  it('publish racing an update with the new version → 409, never a published chapter with a draft model', async () => {
    const id = await createId();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inPublish = new Promise<void>((r) => (entered = r));
    const original = fakeModels.getAreas;
    // The publish loads the chapter (v1), then waits inside the models check while the update commits v2.
    fakeModels.getAreas = async (modelId) => {
      entered();
      await gate;
      return original(modelId);
    };
    let pub: Promise<request.Response>;
    try {
      // The reviewer's interleaving: the client already sends the version its own save will produce (2). Either the
      // publish refuses at once (it loaded v1), or it waits inside the check while the update commits.
      pub = publish(id, 2);
      await Promise.race([inPublish, pub]);
      fakeModels.getAreas = original;
      const upd = await http()
        .put(`/api/chapters/${id}`)
        .set(await alice())
        .send({ ...input({ mainModelId: 'm-draft' }), version: 1 });
      expect(upd.status).toBe(200);
    } finally {
      fakeModels.getAreas = original;
      release();
    }
    const res = await pub;
    expect([res.status, res.body.code]).toEqual([409, 'VERSION_CONFLICT']);
    const doc = (await chapters().findOne({ _id: id }))!;
    expect([doc.state, doc.modelIds]).toEqual(['draft', ['m-draft']]);
  });

  it('publish with the loaded version while an update commits during its checks → 409 from the transaction', async () => {
    const id = await createId();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const inPublish = new Promise<void>((r) => (entered = r));
    const original = fakeModels.getPublishedModels;
    fakeModels.getPublishedModels = async (ids) => {
      entered();
      await gate;
      return original(ids);
    };
    let pub: Promise<request.Response>;
    try {
      pub = publish(id, 1);
      await inPublish;
      fakeModels.getPublishedModels = original;
      const upd = await http()
        .put(`/api/chapters/${id}`)
        .set(await alice())
        .send({ ...input({ mainModelId: 'm-draft' }), version: 1 });
      expect(upd.status).toBe(200);
    } finally {
      fakeModels.getPublishedModels = original;
      release();
    }
    const res = await pub;
    expect([res.status, res.body.params]).toEqual([409, { currentVersion: 2, savedBySelf: true }]);
    expect((await chapters().findOne({ _id: id }))!.state).toBe('draft');
  });

  it('publish with a version other than the loaded one → 409 before any check', async () => {
    const id = await createId({ subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-draft' }] });
    const res = await publish(id, 7);
    expect([res.status, res.body.code, res.body.params]).toEqual([409, 'VERSION_CONFLICT', { currentVersion: 1 }]);
  });

  it('concurrent publish and update of the same version: exactly one wins', async () => {
    const id = await createId();
    const [a, b] = await Promise.all([
      publish(id, 1),
      http()
        .put(`/api/chapters/${id}`)
        .set(await alice())
        .send({ ...input({ name: 'Y' }), version: 1 }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
  });
});

describe('DEVCR MINOR-2: a document over the BSON limit is 422, never 500 (T-B7-04)', () => {
  const table = (i: number) => ({
    id: `t${i}`,
    type: 'table',
    data: { withHeadings: false, content: Array.from({ length: 200 }, () => Array.from({ length: 20 }, () => '')) },
  });

  it(
    '480 empty 200×20 tables (~6 MB JSON) → 413 on create and update before the body is parsed, nothing stored',
    async () => {
      // V11-6: the request limit is the stored-document budget (2 MiB), so a document this large never reaches the
      // schema (the BSON precheck stays the second layer: the grant tests below reach it through a stored document).
      const blocks = [para('p1', 'Lebka'), ...Array.from({ length: 480 }, (_, i) => table(i))];
      const res = await create({ content: { blocks } });
      expect(res.status).toBe(413);
      expect(await chapters().countDocuments()).toBe(0);
      const id = await createId();
      const upd = await http()
        .put(`/api/chapters/${id}`)
        .set(await alice())
        .send({ ...input({ content: { blocks } }), version: 1 });
      expect(upd.status).toBe(413);
      expect((await chapters().findOne({ _id: id }))!.version).toBe(1);
    },
    ciMs(60_000),
  );

  it(
    'a grant that would push a chapter over the limit → 422, not 500 (createGrant and the D5 grant)',
    async () => {
      const id = await createId();
      // A chapter whose stored document is right at the limit (written behind the API's back).
      const filler = 'x'.repeat(16 * 1024 * 1024 - 2_000);
      await chapters().updateOne({ _id: id }, { $set: { description: filler.slice(0, 16 * 1024 * 1024 - 4_000) } });
      const g = await http()
        .post(`/api/chapters/${id}/access-grants`)
        .set(await alice())
        .send({ target: { type: 'user', userId: 'bart' } });
      expect(g.status).toBe(422);
      const p = await publish(id, 1);
      expect(p.status).toBe(422);
      expect((await chapters().findOne({ _id: id }))!.accessGrants).toEqual([]);
    },
    ciMs(60_000),
  );
});

describe('DEVCR MINOR-3: inclusive grant bounds in detail and list, and the full ChapterModelsChanged set', () => {
  const T = new Date('2030-06-01T10:00:00.000Z').getTime();

  it.each([
    ['validFrom', { validFrom: '2030-06-01T12:00:00+02:00' }, [false, true, true]],
    ['validTo', { validTo: '2030-06-01T12:00:00.000+02:00' }, [true, true, false]],
  ] as const)('%s is inclusive to the millisecond (offset honoured)', async (_, bounds, visibleAt) => {
    const id = await createId();
    await publish(id);
    await seedGrants(id, []);
    expect(
      (
        await http()
          .post(`/api/chapters/${id}/access-grants`)
          .set(await alice())
          .send({ target: { type: 'user', userId: 'bart' }, ...bounds })
      ).status,
    ).toBe(201);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const seen: [number, number, number][] = [];
      for (const delta of [-1, 0, 1]) {
        vi.setSystemTime(T + delta);
        const headers = await bart();
        const detail = await http().get(`/api/chapters/${id}`).set(headers);
        const list = await http().get('/api/chapters').set(headers);
        seen.push([delta, detail.status, list.body.total]);
      }
      expect(seen).toEqual([-1, 0, 1].map((delta, i) => [delta, visibleAt[i] ? 200 : 404, visibleAt[i] ? 1 : 0]));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a rename alone emits ChapterModelsChanged with the new name (events.md: name feeds the usage projection)', async () => {
    const id = await createId();
    await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({ ...input({ name: 'Lebka nová' }), version: 1 });
    const changed = (await eventsOf(id)).filter((e) => e.type === 'ChapterModelsChanged').map((e) => e.data);
    expect(changed.at(-1)).toEqual({
      chapterId: id,
      name: 'Lebka nová',
      state: 'draft',
      version: 2,
      modelIds: ['m-pub'],
    });
  });

  it('unpublish emits ChapterUpdated and ChapterModelsChanged with state draft', async () => {
    const id = await createId();
    await publish(id);
    await http()
      .post(`/api/chapters/${id}/unpublish`)
      .set(await alice())
      .send({ version: 2 });
    const v3 = (await eventsOf(id)).filter((e) => (e.data as { version: number }).version === 3);
    expect(v3.map((e) => e.type)).toEqual(['ChapterModelsChanged', 'ChapterUpdated']);
    expect(v3[0]!.data).toMatchObject({ state: 'draft', modelIds: ['m-pub'] });
  });
});

describe('DEVCR-M2-9 MINOR-1: a control character in a list query is 400, never 500', () => {
  it('name, searchText, creatorName and modelName with a NUL (or ESC) → 400 REQUEST_INVALID naming the parameter', async () => {
    await createId();
    for (const parameter of ['name', 'searchText', 'creatorName', 'modelName']) {
      for (const value of ['a\u0000b', '\u0000', '\u001b[1m']) {
        const res = await http()
          .get('/api/chapters')
          .query({ [parameter]: value })
          .set(await alice());
        expect([parameter, JSON.stringify(value), res.status, res.body.code, res.body.errors?.[0]?.parameter]).toEqual([
          parameter,
          JSON.stringify(value),
          400,
          'REQUEST_INVALID',
          parameter,
        ]);
      }
    }
    // whitespace control characters are ordinary text
    const tab = await http()
      .get('/api/chapters')
      .query({ name: 'Leb\tka', searchText: 'leb\nka' })
      .set(await alice());
    expect(tab.status).toBe(200);
  });
});

describe('DEVCR MINOR-4 and NITs', () => {
  it('MINOR-4: description longer than 2000 characters → 400; 2000 is fine', async () => {
    expect((await create({ description: 'x'.repeat(2001) })).status).toBe(400);
    expect((await create({ description: 'x'.repeat(2000) })).status).toBe(201);
  });

  it('NIT2: validTo equal to validFrom → 422 (the contract says "after")', async () => {
    const id = await createId();
    const res = await http()
      .post(`/api/chapters/${id}/access-grants`)
      .set(await alice())
      .send({
        target: { type: 'all-authenticated' },
        validFrom: '2030-06-01T10:00:00Z',
        validTo: '2030-06-01T12:00:00+02:00',
      });
    expect([res.status, res.body.errors]).toEqual([
      422,
      [{ pointer: '/validTo', code: 'ACCESS_GRANT_INTERVAL_INVALID' }],
    ]);
  });

  it('NIT4: name and searchText together narrow the list (AND)', async () => {
    const a = await createId({ name: 'Lebka zepředu' });
    await createId({ name: 'Lebka zezadu' });
    await createId({ name: 'Pánev zepředu' });
    const res = await http()
      .get('/api/chapters?name=lebka&searchText=zepředu')
      .set(await alice());
    expect((res.body.elements as { id: string }[]).map((e) => e.id)).toEqual([a]);
  });

  it('NIT5: publishing does not add the D5 grant past MAX_ACCESS_GRANTS (422 ACCESS_GRANT_LIMIT)', async () => {
    const id = await createId();
    await seedGrants(
      id,
      Array.from({ length: 500 }, (_, i) => ({ id: `u${i}`, target: { type: 'user', userId: `s${i}` } })),
    );
    const res = await publish(id, 1);
    expect([res.status, res.body.errors?.[0]?.code]).toEqual([422, 'ACCESS_GRANT_LIMIT']);
    expect((await chapters().findOne({ _id: id }))!.accessGrants).toHaveLength(500);
  });

  it('DEVCR access probe: 13 list queries as a student count only the readable chapter', async () => {
    const grantTo = async (id: string, body: unknown) =>
      http()
        .post(`/api/chapters/${id}/access-grants`)
        .set(await alice())
        .send(body as object);
    const draft = await createId({ name: 'A draft' });
    const pub = await createId({ name: 'B pub' });
    await publish(pub);
    const onlyDana = await createId({ name: 'C dana' });
    await publish(onlyDana);
    await seedGrants(onlyDana, [{ target: { type: 'user', userId: 'dana' } }]);
    const expired = await createId({ name: 'D expired' });
    await publish(expired);
    await seedGrants(expired, [
      { target: { type: 'user', userId: 'bart' }, validTo: new Date('2020-01-01T00:00:00Z') },
    ]);
    const future = await createId({ name: 'E future' });
    await publish(future);
    await seedGrants(future, [{ validFrom: new Date('2099-01-01T00:00:00+02:00') }]);
    const group = await createId({ name: 'F group' });
    await publish(group);
    await seedGrants(group, [{ target: { type: 'group', groupId: 'x' } }]);
    expect((await grantTo(draft, { target: { type: 'user', userId: 'bart' } })).status).toBe(201);
    const queries = [
      '',
      '?state=draft',
      '?modelId=m-pub',
      '?modelName=Leb',
      '?sortBy=updated',
      '?page=1&size=1',
      '?page=99&size=100',
      '?ownerId=alice',
      '?createdFrom=2000-01-01T00:00:00Z&createdTo=2100-01-01T00:00:00%2B02:00',
      '?name=D',
      '?searchText=draft',
    ];
    for (const q of queries) {
      const res = await http()
        .get(`/api/chapters${q}`)
        .set(await bart());
      expect(res.status, q).toBe(200);
      expect(res.body.total, q).toBe(['?state=draft', '?name=D', '?searchText=draft'].includes(q) ? 0 : 1);
      for (const e of res.body.elements as { id: string }[]) expect(e.id, q).toBe(pub);
    }
    // A listing by creator is staff's only (CH-071).
    for (const q of ['?sortBy=creatorName&sortDir=desc', '?creatorId=alice', '?creatorName=a'])
      expect(
        (
          await http()
            .get(`/api/chapters${q}`)
            .set(await bart())
        ).status,
        q,
      ).toBe(403);
    const bartP: Principal = { sub: 'bart', roles: new Set(['student']) };
    const api = app.get(ChaptersPublicApi);
    expect(await api.filterReadable(bartP, [draft, pub, onlyDana, expired, future, group, 'nope', pub])).toEqual([pub]);
  });

  it('DEVCR sanitize probe: every inline field, tunes and extra keys are clean after create and update', async () => {
    const evil =
      '<img src=x onerror=alert(1)><script>alert(2)</script><a href="javascript:alert(3)" onclick="x">l</a><svg onload=alert(4)>';
    const evilContent = () => ({
      time: 1,
      version: '2.31',
      evilTop: evil,
      blocks: [
        { id: 'p1', type: 'paragraph', data: { text: `ok ${evil}`, extra: evil }, tunes: { t: evil }, extra: evil },
        { id: 'h1', type: 'header', data: { text: `${evil}H`, level: 1 } },
        {
          id: 'l1',
          type: 'list',
          data: { style: 'ordered', meta: { evil }, items: [{ content: `${evil}x`, meta: { evil }, items: [] }] },
        },
        { id: 'q1', type: 'quote', data: { text: `${evil}q`, caption: evil } },
        { id: 't1', type: 'table', data: { withHeadings: false, content: [[`${evil}c`]], caption: evil } },
      ],
    });
    const clean = (doc: unknown) => {
      const s = JSON.stringify(doc);
      for (const bad of [
        'onerror',
        '<script',
        'javascript:',
        'onclick',
        '<svg',
        'onload',
        'evilTop',
        'extra',
        '"tunes"',
        '"evil"',
      ]) {
        expect(s.includes(bad), bad).toBe(false);
      }
    };
    const res = await create({
      content: evilContent(),
      subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }],
    });
    expect(res.status).toBe(201);
    clean((await chapters().findOne({ _id: res.body.id }))!.content);
    const upd = await http()
      .put(`/api/chapters/${res.body.id}`)
      .set(await alice())
      .send({ ...input({ content: evilContent() }), version: 1 });
    expect(upd.status).toBe(200);
    clean(upd.body.content);
    clean((await chapters().findOne({ _id: res.body.id }))!.content);
    expect(JSON.stringify(await outbox().find().toArray())).not.toContain('onerror');
  });
});

describe('NIT1: the two forms of the access-grant condition agree (access.ts grantApplies ↔ accessGrantFilter)', () => {
  // CRS-016 (V11-7): group grants are part of both forms; the caller's groups come in as `groupIds` (S6).
  it('CRS-016: on every target (groups included) × validFrom × validTo around now, to the millisecond', async () => {
    const now = new Date('2030-06-01T10:00:00.000Z');
    const at = (ms: number | null) => (ms === null ? null : new Date(now.getTime() + ms));
    const bounds = [null, -1, 0, 1];
    const targets: AccessGrantDocument['target'][] = [
      { type: 'all-authenticated' },
      { type: 'user', userId: 'bart' },
      { type: 'user', userId: 'dana' },
      { type: 'group', groupId: 'G' },
      { type: 'group', groupId: 'G2' },
      { type: 'group' },
    ];
    const grants: AccessGrantDocument[] = [];
    for (const target of targets)
      for (const from of bounds)
        for (const to of bounds)
          grants.push({
            id: `g${grants.length}`,
            target,
            validFrom: at(from),
            validTo: at(to),
            origin: { type: 'direct' },
            creatorId: 'alice',
            created: now,
          });
    const probe = t.db.collection<ChapterDocument>('chapters_probe');
    await probe.deleteMany({});
    await probe.insertMany(grants.map((g) => ({ _id: g.id, accessGrants: [g] }) as unknown as ChapterDocument));
    const callers: [Principal, string[]][] = [
      [{ sub: 'bart', roles: new Set(['student'] as const) }, ['G']],
      [{ sub: 'dana', roles: new Set(['student', 'teacher'] as const) }, []],
      [{ sub: 'erik', roles: new Set(['student'] as const) }, ['G', 'G2', 'G3']],
    ];
    for (const [principal, groupIds] of callers) {
      const byJs = grants
        .filter((g) => grantApplies(g, principal, groupIds, now))
        .map((g) => g.id)
        .sort();
      const byMongo = (await probe.find(accessGrantFilter(principal, groupIds, now)).toArray())
        .map((d) => d._id)
        .sort();
      expect(byMongo, principal.sub).toEqual(byJs);
      // inclusive bounds: from = now and to = now apply; from = now+1 or to = now-1 do not
      expect(byJs.length, principal.sub).toBeGreaterThan(0);
    }
    const count = (sub: string, groupIds: string[]) =>
      grants.filter((g) => grantApplies(g, { sub, roles: new Set(['student']) }, groupIds, now)).length;
    // applicable targets × (null, -1, 0) for validFrom × (null, 0, 1) for validTo
    expect(count('bart', ['G'])).toBe(3 * 3 * 3); // all, user bart, group G
    expect(count('bart', [])).toBe(2 * 3 * 3); // without groups read: no group grant (fail closed)
    expect(count('erik', ['G', 'G2', 'G3'])).toBe(3 * 3 * 3); // all, G, G2 (a group grant without groupId never)
    await probe.drop();
  });
});

describe('MINOR-2: recognising Mongo’s too-large refusal (the fallback behind the BSON size check)', () => {
  /** What the driver and server actually throw when a document is over the limit (probed against mongo 8.0.38). */
  async function refusal(write: () => Promise<unknown>): Promise<unknown> {
    try {
      await write();
    } catch (e) {
      return e;
    }
    throw new Error('the write was not refused');
  }
  const probe = () => t.db.collection<{ _id: string; pad?: string }>('chapters_probe');
  const MiB = 1024 * 1024;

  it('insert just over 16 MiB (server 10334), an update growing a document over it (17419), a 17 MiB command (driver RangeError)', async () => {
    await probe().deleteMany({});
    const insertOver = await refusal(() => probe().insertOne({ _id: 'a', pad: 'x'.repeat(16 * MiB + 10_000) }));
    await probe().insertOne({ _id: 'b', pad: 'x'.repeat(9 * MiB) });
    const updateOver = await refusal(() => probe().updateOne({ _id: 'b' }, { $set: { more: 'x'.repeat(8 * MiB) } }));
    const commandOver = await refusal(() => probe().insertOne({ _id: 'c', pad: 'x'.repeat(17 * MiB) }));
    for (const [name, e] of Object.entries({ insertOver, updateOver, commandOver })) {
      expect(
        isTooLarge(e),
        `${name}: ${(e as Error).name} ${(e as { code?: unknown }).code} ${(e as Error).message?.slice(0, 80)}`,
      ).toBe(true);
    }
    expect(isTooLarge({ code: 11000 })).toBe(false);
    expect(isTooLarge(new Error('larger than the maximum'))).toBe(false);
    expect(isTooLarge(null)).toBe(false);
    await probe().drop();
  });
});

describe('getChapterNames (QZ-004 for quizzes, main 30. 11.; DEVCR-M3-4 NIT-5)', () => {
  it('names existing chapters only; exactly CHAPTER_NAMES_LIMIT distinct ids pass, one more throws', async () => {
    const id = await createId();
    const api = app.get(ChaptersPublicApi);
    expect(await api.getChapterNames([id, 'gone', id])).toEqual(new Map([[id, 'Lebka']]));
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
    expect((await api.getChapterNames([...ids(CHAPTER_NAMES_LIMIT), ...ids(10)])).size).toBe(0);
    await expect(api.getChapterNames(ids(CHAPTER_NAMES_LIMIT + 1))).rejects.toThrow(/at most/);
  });
});

// ------------------------------------------------------------------------------- readable chapters = getChapter (#374)

describe('every readable-chapter filter answers as getChapter (#374)', () => {
  // Every role combination × owner / foreign × published / draft × granted / not: what getChapter answers 200 for is
  // exactly what the plain list, filterReadable (quiz chapter-access, R49), the course chapters (CRS-006), the reading
  // progress (R56) and the image access (FILE-026) return. chapter.list-issues (an unconditional admin cell) belongs to
  // the hasIssues=true list only and never widens them: an admin without the teacher role who owns a draft or ungranted
  // chapter (AUTH-006: a teacher who lost the role) cannot read it anywhere.
  const ROLE_SETS = [
    ['student'],
    ['teacher'],
    ['admin'],
    ['admin', 'student'],
    ['teacher', 'admin'],
    ['student', 'teacher'],
  ];
  const variants = ['me', 'other'].flatMap((owner) =>
    (['published', 'draft'] as const).flatMap((state) =>
      [true, false].map((granted) => ({ id: `rc-${owner}-${state}-${granted ? 'g' : 'n'}`, owner, state, granted })),
    ),
  );

  async function seedVariants(sub: string): Promise<void> {
    const now = new Date();
    await chapters().insertMany(
      variants.map((v) => ({
        _id: v.id,
        name: v.id,
        nameKey: v.id,
        creatorNameKey: '',
        description: null,
        content: basic() as never,
        mainModelId: 'm-pub',
        subchapterModels: [],
        modelIds: ['m-pub'],
        state: v.state,
        ownerId: v.owner === 'me' ? sub : 'someone-else',
        creatorId: v.owner === 'me' ? sub : 'someone-else',
        creatorName: null,
        created: now,
        updated: now,
        version: 1,
        accessGrants: v.granted
          ? [
              {
                id: 'g-all',
                target: { type: 'all-authenticated' as const },
                validFrom: null,
                validTo: null,
                origin: { type: 'direct' as const },
                creatorId: 'x',
                created: now,
              },
            ]
          : [],
      })),
    );
    await t.db.collection<ReadingDocument>(READING_COLLECTION).insertMany(
      variants.map((v) => ({
        _id: `${sub}:${v.id}`,
        userId: sub,
        chapterId: v.id,
        lastSubchapterId: 'h1',
        readSubchapterIds: [],
        lastVisited: now,
      })),
    );
  }

  for (const roles of ROLE_SETS) {
    it(`${roles.join('+')}: list, filterReadable, course chapters, reading progress and images = getChapter`, async () => {
      const sub = `rc-${roles.join('-')}`;
      await seedVariants(sub);
      const headers = await auth(sub, roles);
      const principal: Principal = { sub, roles: new Set(roles) as Principal['roles'] };
      const ids = variants.map((v) => v.id);

      const expected: string[] = [];
      for (const id of ids) {
        const status = (await http().get(`/api/chapters/${id}`).set(headers)).status;
        // Not readable = 404 (D7), or 403 for an owner whose roles have no owner cell (admin, student).
        expect([200, 403, 404], `${id} ${status}`).toContain(status);
        if (status === 200) expected.push(id);
      }
      expected.sort();

      const list = await http().get('/api/chapters?size=100').set(headers);
      expect(list.status).toBe(200);
      const listed = (list.body.elements as { id: string }[]).map((e) => e.id).sort();
      expect.soft(listed, 'listChapters').toEqual(expected);
      expect.soft(list.body.total, 'listChapters total').toBe(expected.length);

      expect
        .soft((await app.get(ChaptersPublicApi).filterReadable(principal, ids)).sort(), 'filterReadable')
        .toEqual(expected);
      const course = await app.get(CourseChapterDirectory).readableChapterIds(principal, ids, async () => []);
      expect.soft([...course].sort(), 'course chapters').toEqual(expected);

      const reading = await http().get('/api/chapters/reading-progress?size=20').set(headers);
      expect(reading.status).toBe(200);
      const readingIds = (reading.body.elements as { chapter: { id: string } }[]).map((e) => e.chapter.id).sort();
      expect.soft(readingIds, 'reading progress').toEqual(expected);
      // The counts of the reading summary: every seeded chapter has its one subchapter opened, none read (in progress).
      expect.soft(await app.get(ReadingService).counts(principal), 'reading counts').toEqual({
        inProgress: expected.length,
        completed: 0,
      });

      const images = app.get(ImagesService);
      const readableImages: string[] = [];
      for (const id of ids) {
        const image = {
          _id: `img-${id}`,
          uploaderId: 'someone-else',
          chapterIds: [id],
        } as unknown as ChapterImageDocument;
        if (await images.canRead(image, { sub, principal })) readableImages.push(id);
      }
      expect.soft(readableImages.sort(), 'image access').toEqual(expected);
    });
  }

  it('searchChapters is decided by the same actions as getChapter (its guard filter is the read filter)', () => {
    expect(matrix.operations.get('searchChapters')).toEqual(matrix.operations.get('getChapter'));
  });

  it('an admin without the teacher role does not read the draft or ungranted chapter they own', async () => {
    const sub = 'rc-admin-owner';
    await seedVariants(sub);
    const headers = await auth(sub, ['admin']);
    const principal: Principal = { sub, roles: new Set(['admin']) };
    const hidden = ['rc-me-published-n', 'rc-me-draft-g', 'rc-me-draft-n'];
    for (const id of hidden) {
      expect((await http().get(`/api/chapters/${id}`).set(headers)).status, id).not.toBe(200);
    }
    const listed = (await http().get('/api/chapters?size=100').set(headers)).body.elements as { id: string }[];
    for (const id of hidden)
      expect(
        listed.map((e) => e.id),
        id,
      ).not.toContain(id);
    expect(await app.get(ChaptersPublicApi).filterReadable(principal, hidden)).toEqual([]);
  });
});

describe('T-B9-10, R105: a collaborator change is decided again inside its write (DEVCR-393 MAJOR-1)', () => {
  // Deterministic: the request's chapter is the one the guard decided on (dana owned it); the chapter then changes
  // hands before the write (synthetic, as the import's S9 test). The collaborator writes are not versioned, so only the
  // check in the write's transaction can refuse them.
  const danaP: Principal = { sub: 'dana', roles: new Set(['teacher']) };
  async function handedOver(collaborators: { userId: string; right: 'share' }[]) {
    const id = await createId({}, dana);
    await chapters().updateOne({ _id: id }, { $set: { collaborators } });
    const stale = (await chapters().findOne({ _id: id }))!;
    await chapters().updateOne({ _id: id }, { $set: { ownerId: 'alice' } });
    return stale;
  }
  const refusedAudit = (id: string) =>
    log
      .lines()
      .find(
        (l) =>
          l['event.outcome'] === 'denied' &&
          l['event.action'] === 'chapter.collaborators' &&
          l['mish.entity.id'] === id,
      );

  it('PUT by the previous owner (herself as collaborator) → NOT_PERMITTED, the list unchanged, audited', async () => {
    const stale = await handedOver([]);
    const res = await app
      .get(ChaptersService)
      .putCollaborator(stale, 'dana', 'share', collaboratorCheck(matrix, danaP));
    expect(res.ok ? null : res.error.code).toBe('NOT_PERMITTED');
    expect((await chapters().findOne({ _id: stale._id }))!.collaborators).toEqual([]);
    expect(refusedAudit(stale._id)?.['mish.permissions']).toEqual(['chapter.manage-collaborators']);
    expect(refusedAudit(stale._id)?.['mish.entity.name']).toBe(stale.name);
  });

  it('DELETE by the previous owner → NOT_PERMITTED, the new owner’s collaborators stay', async () => {
    const stale = await handedOver([{ userId: 'eva', right: 'share' }]);
    const res = await app.get(ChaptersService).deleteCollaborator(stale, 'eva', collaboratorCheck(matrix, danaP));
    expect(res.ok ? null : res.error.code).toBe('NOT_PERMITTED');
    expect((await chapters().findOne({ _id: stale._id }))!.collaborators).toEqual([{ userId: 'eva', right: 'share' }]);
    expect(refusedAudit(stale._id)?.['mish.entity.name']).toBe(stale.name);
  });

  it('over HTTP: the chapter handed to alice between the guard and the write → dana’s self-share 403 NOT_PERMITTED, audited', async () => {
    // The controller's wiring of the check (DEVCR-393 R2-1): the guard decided on dana's chapter, the write must not.
    const id = await createId({}, dana);
    owners.during = async () => {
      await chapters().updateOne({ _id: id }, { $set: { ownerId: 'alice' } });
    };
    const res = await http()
      .put(`/api/chapters/${id}/collaborators/dana`)
      .set(await dana())
      .send({ right: 'share' });
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect((await chapters().findOne({ _id: id }))!.collaborators ?? []).toEqual([]);
    const denied = refusedAudit(id);
    expect([denied?.['user.id'], denied?.['mish.permissions']]).toEqual(['dana', ['chapter.manage-collaborators']]);
  });

  it('control: the owner unchanged → the same calls write; the admin passes the check on any chapter', async () => {
    const id = await createId({}, dana);
    const doc = (await chapters().findOne({ _id: id }))!;
    const service = app.get(ChaptersService);
    expect((await service.putCollaborator(doc, 'eva', 'share', collaboratorCheck(matrix, danaP))).ok).toBe(true);
    const carolP: Principal = { sub: 'carol', roles: new Set(['admin']) };
    expect((await service.deleteCollaborator(doc, 'eva', collaboratorCheck(matrix, carolP))).ok).toBe(true);
    expect((await chapters().findOne({ _id: id }))!.collaborators).toEqual([]);
  });
});

describe('T-B7-15 (ADR 0010 R106, #394): a co-author’s save is decided again inside its write', () => {
  // Deterministic, as T-B9-10 above: the guard decided on the chapter the loader read (dana a co-author); the right is
  // then taken away (or lowered to `share`) before the save's transaction. Taking a right away does not change the
  // chapter's version, so only the check on the transaction's read can refuse the save.
  const danaP: Principal = { sub: 'dana', roles: new Set(['teacher']) };
  async function coAuthored(right: 'edit' | 'share' = 'edit'): Promise<ChapterDocument> {
    const id = await createId({}, alice);
    await chapters().updateOne({ _id: id }, { $set: { collaborators: [{ userId: 'dana', right }] } });
    return (await chapters().findOne({ _id: id }))!;
  }
  const revoke = (id: string, to: 'share' | null = null) =>
    chapters().updateOne({ _id: id }, { $set: { collaborators: to === null ? [] : [{ userId: 'dana', right: to }] } });
  const deniedFor = (id: string, action: string) =>
    log
      .lines()
      .find(
        (l) =>
          l['event.outcome'] === 'denied' &&
          l['event.dataset'] === 'mish.audit' &&
          l['event.action'] === action &&
          l['mish.entity.id'] === id,
      );
  const body = (over: Record<string, unknown> = {}) => ({ ...input({ name: 'Lebka – Dana' }), version: 1, ...over });

  it('service: update over a stale chapter whose right was taken away → NOT_PERMITTED, nothing saved, audited', async () => {
    const stale = await coAuthored();
    await revoke(stale._id);
    const res = await app.get(ChaptersService).update(stale, body(), danaP);
    expect(res.ok ? null : res.error.code).toBe('NOT_PERMITTED');
    const now = (await chapters().findOne({ _id: stale._id }))!;
    expect([now.version, now.name]).toEqual([1, 'Lebka']);
    expect(await t.db.collection(CHAPTER_VERSIONS_COLLECTION).countDocuments({ chapterId: stale._id })).toBe(0);
    expect(deniedFor(stale._id, 'update')?.['mish.permissions']).toEqual([
      'chapter.edit-own',
      'chapter.edit-others',
      'chapter.edit-collaborator',
    ]);
  });

  it('over HTTP: PUT by the co-author, the right taken away between the guard and the write → 403 NOT_PERMITTED', async () => {
    const doc = await coAuthored();
    areasHook.during = () => revoke(doc._id).then(() => undefined);
    const res = await http()
      .put(`/api/chapters/${doc._id}`)
      .set(await dana())
      .send(body());
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect((await chapters().findOne({ _id: doc._id }))!.version).toBe(1);
    expect(deniedFor(doc._id, 'update')?.['user.id']).toBe('dana');
  });

  it('over HTTP: edit lowered to share in between → 403 as well (share is not a right to edit)', async () => {
    const doc = await coAuthored();
    areasHook.during = () => revoke(doc._id, 'share').then(() => undefined);
    const res = await http()
      .put(`/api/chapters/${doc._id}`)
      .set(await dana())
      .send(body());
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
  });

  it('over HTTP: restore by the co-author, the right taken away in between → 403 NOT_PERMITTED, audited chapter.restore', async () => {
    const doc = await coAuthored();
    const saved = await http()
      .put(`/api/chapters/${doc._id}`)
      .set(await alice())
      .send(body());
    expect(saved.status).toBe(200);
    areasHook.during = () => revoke(doc._id).then(() => undefined);
    const res = await http()
      .post(`/api/chapters/${doc._id}/versions/1/restore?version=2`)
      .set(await dana())
      .send();
    expect([res.status, res.body.code]).toEqual([403, 'NOT_PERMITTED']);
    expect((await chapters().findOne({ _id: doc._id }))!.version).toBe(2);
    expect(deniedFor(doc._id, 'chapter.restore')?.['mish.permissions']).toEqual([
      'chapter.restore-version',
      'chapter.restore-version-collaborator',
    ]);
  });

  it('control: the right kept → 200; savedBy dana; audited update with chapter.edit-collaborator (who saved, AUD-001)', async () => {
    const doc = await coAuthored();
    const res = await http()
      .put(`/api/chapters/${doc._id}`)
      .set(await dana())
      .send(body());
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ownerId: 'alice', creatorId: 'alice', version: 2, name: 'Lebka – Dana' });
    expect((await chapters().findOne({ _id: doc._id }))!.savedBy).toBe('dana');
    const saved = log
      .lines()
      .find(
        (l) =>
          l['event.dataset'] === 'mish.audit' &&
          l['event.action'] === 'update' &&
          l['event.outcome'] === 'success' &&
          l['mish.entity.id'] === doc._id,
      );
    expect([saved?.['user.id'], saved?.['mish.permissions']]).toEqual(['dana', ['chapter.edit-collaborator']]);
  });

  it('F18 with two authors: alice saves first, dana’s save over the old version → 409 VERSION_CONFLICT (currentVersion 2)', async () => {
    const doc = await coAuthored();
    const first = await http()
      .put(`/api/chapters/${doc._id}`)
      .set(await alice())
      .send(body({ name: 'Alice' }));
    expect(first.status).toBe(200);
    const second = await http()
      .put(`/api/chapters/${doc._id}`)
      .set(await dana())
      .send(body({ name: 'Dana' }));
    expect([second.status, second.body.code, second.body.params]).toEqual([
      409,
      'VERSION_CONFLICT',
      { currentVersion: 2, savedByName: 'alice' },
    ]);
    expect((await chapters().findOne({ _id: doc._id }))!.name).toBe('Alice');
  });
});

describe('O5 (ADR 0010, #394): changeChapterOwner with keepPreviousOwnerAs', () => {
  const owner = (id: string, extra: Record<string, unknown>) =>
    carol().then((h) =>
      http()
        .put(`/api/chapters/${id}/owner`)
        .set(h)
        .send({ ownerId: 'dana', version: 1, ...extra }),
    );
  const collaboratorsOf = async (id: string) => (await chapters().findOne({ _id: id }))!.collaborators ?? [];

  it('without it the previous owner gets nothing (R105, the default); with it she becomes a co-author, audited', async () => {
    const plain = await createId();
    expect((await owner(plain, {})).status).toBe(200);
    expect(await collaboratorsOf(plain)).toEqual([]);
    const kept = await createId();
    const res = await owner(kept, { keepPreviousOwnerAs: 'edit' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.ownerId).toBe('dana');
    expect(await collaboratorsOf(kept)).toEqual([{ userId: 'alice', right: 'edit' }]);
    const audit = log
      .lines()
      .find((l) => l['event.action'] === 'chapter.collaborators' && l['mish.entity.id'] === kept);
    expect([audit?.['user.id'], audit?.['mish.collaborator.id'], audit?.['mish.collaborator.to']]).toEqual([
      'carol',
      'alice',
      'edit',
    ]);
    // alice, now a co-author, still edits; dana is the owner.
    const put = await http()
      .put(`/api/chapters/${kept}`)
      .set(await alice())
      .send({ ...input(), version: 2 });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
  });

  it('a co-author made the owner leaves the list (R105) and the previous owner takes the place', async () => {
    const id = await createId();
    await chapters().updateOne(
      { _id: id },
      {
        $set: {
          collaborators: [
            { userId: 'dana', right: 'edit' },
            { userId: 'eva', right: 'share' },
          ],
        },
      },
    );
    expect((await owner(id, { keepPreviousOwnerAs: 'edit' })).status).toBe(200);
    expect(await collaboratorsOf(id)).toEqual([
      { userId: 'eva', right: 'share' },
      { userId: 'alice', right: 'edit' },
    ]);
  });

  it('422 on /keepPreviousOwnerAs: the previous owner no known teacher, or the list full; 400 for another right', async () => {
    const id = await createId();
    owners.allow = true;
    // isTeacher: the new owner yes, the previous one no.
    let calls = 0;
    const real = fakeOwners.isTeacher;
    fakeOwners.isTeacher = async () => ++calls === 1;
    try {
      const res = await owner(id, { keepPreviousOwnerAs: 'edit' });
      expect([res.status, res.body.errors]).toEqual([
        422,
        [{ pointer: '/keepPreviousOwnerAs', code: 'COLLABORATOR_NOT_TEACHER' }],
      ]);
    } finally {
      fakeOwners.isTeacher = real;
    }
    const full = Array.from({ length: 50 }, (_, i) => ({ userId: `t-${i}`, right: 'share' as const }));
    await chapters().updateOne({ _id: id }, { $set: { collaborators: full } });
    const limit = await owner(id, { keepPreviousOwnerAs: 'edit' });
    expect([limit.status, limit.body.errors]).toEqual([
      422,
      [{ pointer: '/keepPreviousOwnerAs', code: 'COLLABORATOR_LIMIT_REACHED', params: { maxCollaborators: 50 } }],
    ]);
    expect((await chapters().findOne({ _id: id }))!.ownerId).toBe('alice');
    expect((await owner(id, { keepPreviousOwnerAs: 'share' })).status).toBe(400);
  });
});

describe('reconcileChapter leaves out a grant to a group already deleted (DEVCR-393 R2-2, CRS-020)', () => {
  it('the tombstone is set, the projection still holds the grant → a share writes only the grant to the live group', async () => {
    const id = await createId({}, alice);
    const grant = (grantId: string, groupId: string) => ({
      grantId,
      target: { type: 'group', groupId },
      validFrom: null,
      validTo: null,
      createdByAdmin: false,
      creatorId: 'dana',
      created: new Date(),
    });
    // dana's course with alice's chapter: one grant to a group deleted meanwhile, one to a live group.
    await t.db.collection('chapters_courses').insertOne({
      _id: 'c-r2',
      layoutVersion: 1,
      deletedAtVersion: null,
      chapterIds: [id],
      ownerIds: ['dana'],
      grants: [grant('g-gone', 'grp-gone'), grant('g-live', 'grp-live')],
      revokedGrantIds: [],
    } as never);
    await t.db
      .collection('chapters_groups')
      .insertOne({ _id: 'grp-gone', deletedAtVersion: 3, expiresAt: new Date(Date.now() + 86_400_000) } as never);
    const res = await http()
      .put(`/api/chapters/${id}/collaborators/dana`)
      .set(await alice())
      .send({ right: 'share' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const inherited = (await chapters().findOne({ _id: id }))!.accessGrants.filter((g) => g.origin.type === 'course');
    expect(inherited.map((g) => g.origin.courseGrantId)).toEqual(['g-live']);
  });
});
