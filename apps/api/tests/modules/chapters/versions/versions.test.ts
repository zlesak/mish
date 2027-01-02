import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Collection } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { defaultFlagValues } from '@mish/flags';
import {
  loadMatrix,
  OUTBOX_COLLECTION,
  ServiceKitModule,
  type OutboxDocument,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { areaIdOf, modelAreas } from '../../../shared/areas.fixture';
import { FlagsModule } from '../../../../src/modules/flags';
import { ModelsPublicApi, type ModelAreas, type PublishedModelRef } from '../../../../src/modules/models';
import { CHAPTERS_COLLECTION, type ChapterDocument } from '../../../../src/modules/chapters/chapter';
import { ChaptersModule } from '../../../../src/modules/chapters/index';
import { ChapterTextSearch, GroupDirectory, OwnerDirectory } from '../../../../src/modules/chapters/ports';
import { imageCleanupTask } from '../../../../src/modules/chapters/images/cleanup';
import {
  CHAPTER_IMAGES_BUCKET,
  CHAPTER_IMAGES_COLLECTION,
  CHAPTER_IMAGE_UPLOADERS_COLLECTION,
  type ChapterImageDocument,
} from '../../../../src/modules/chapters/images/image';
import { makePng } from '../images/images.fixture';
import { IMAGE_VIRUS_SCANNER } from '../../../../src/modules/chapters/images/images.service';
import {
  CHAPTER_VERSIONS_COLLECTION,
  MAX_CHAPTER_VERSIONS,
  MAX_NAMED_VERSIONS,
  VERSION_TTL_MS,
  type ChapterVersionDocument,
} from '../../../../src/modules/chapters/versions/version';
import * as summaries from '../../../../src/modules/chapters/versions/changes';
import {
  chaptersHoldingInHistory,
  findVersion,
  HISTORY_HOLDERS_BATCH,
} from '../../../../src/modules/chapters/versions/versions';

// PV-13 (#54, ADR 0009 R92): the version history of a chapter end to end on a Testcontainers Mongo replica set, with
// the real migrations and the real image store. CH-042 (every save writes the previous state in its transaction, 20
// newest, 180 days, gone with the chapter), CH-043 (restore = a save through the same validation over the current
// version, 409 otherwise), CH-044 (owner and admin only; the generated matrix cells are in chapters.test.ts) and
// CH-045 (an image only the history uses is not cleaned up; restoring brings it back).

interface FakeModel {
  name: string;
  published: boolean;
  areas: ModelAreas;
}
const models = new Map<string, FakeModel>();
const fakeModels: ModelsPublicApi = {
  getModelForQuiz: async () => null,
  getPublishedModels: async (ids) =>
    [...new Set(ids)].flatMap((id): PublishedModelRef[] =>
      models.get(id)?.published ? [{ id, name: models.get(id)!.name, version: 1 }] : [],
    ),
  getAreas: async (id) => models.get(id)?.areas ?? null,
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async (ids) =>
    new Map(ids.flatMap((id) => (models.has(id) ? [[id, models.get(id)!.name] as const] : []))),
};
const names = new Map([
  ['alice', 'Alice Nováková'],
  ['carol', 'Carol Správcová'],
]);
const fakeOwners: OwnerDirectory = {
  isTeacher: async () => true,
  displayNames: async (ids) => new Map(ids.flatMap((id) => (names.has(id) ? [[id, names.get(id)!] as const] : []))),
  profiles: async () => new Map(),
};
const fakeGroups: GroupDirectory = {
  groupIdsOf: async () => [],
  grantableGroup: async () => null,
  grantedGroups: async () => new Map(),
  visibleGroupIds: async () => new Set(),
  countLosing: async () => ({ students: 0, perKey: new Map() }),
  courseNames: async () => new Map(),
};

@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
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
  // The real migrations: the history's indexes (unique chapter + version, TTL) come from there.
  await runMigrations({ url: withDatabase(inject('mongoUrl'), t.db.databaseName) });
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix: loadMatrix(),
        logger: log.logger,
        keys: issuer.keys,
      }),
      FakeTextSearchModule,
      FlagsModule.forRoot(defaultFlagValues()),
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModels)
    .overrideProvider(OwnerDirectory)
    .useValue(fakeOwners)
    .overrideProvider(GroupDirectory)
    .useValue(fakeGroups)
    .overrideProvider(IMAGE_VIRUS_SCANNER)
    .useValue({ scan: async () => ({ verdict: 'clean' }) } satisfies VirusScanner)
    .compile();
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
  for (const c of [
    CHAPTERS_COLLECTION,
    CHAPTER_VERSIONS_COLLECTION,
    OUTBOX_COLLECTION,
    CHAPTER_IMAGES_COLLECTION,
    CHAPTER_IMAGE_UPLOADERS_COLLECTION,
    `${CHAPTER_IMAGES_BUCKET}.files`,
    `${CHAPTER_IMAGES_BUCKET}.chunks`,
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
const chapters = () => t.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);
const versions = () => t.db.collection<ChapterVersionDocument>(CHAPTER_VERSIONS_COLLECTION);
const images = () => t.db.collection<ChapterImageDocument>(CHAPTER_IMAGES_COLLECTION);

const para = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const h = (id: string, level: number, text: string) => ({ id, type: 'header', data: { text, level } });
const imageBlock = (id: string, imageId: string) => ({
  id,
  type: 'image',
  data: { file: { imageId }, alt: 'Lebka zepředu', caption: '' },
});
const link = (color: string) =>
  `<mark class="texture-link" data-model-id="m-pub" data-texture-id="t1" data-area-id="${areaIdOf(color)}">lebka</mark>`;
const input = (text: string, over: Record<string, unknown> = {}) => ({
  name: 'Lebka',
  description: 'Popis',
  content: { blocks: [para('p1', text)] },
  mainModelId: 'm-pub',
  subchapterModels: [],
  ...over,
});

async function create(over: Record<string, unknown> = {}, who = alice): Promise<string> {
  const res = await http()
    .post('/api/chapters')
    .set(await who())
    .send(input('Text 1', over));
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id as string;
}
async function save(id: string, version: number, text: string, over: Record<string, unknown> = {}, who = alice) {
  return http()
    .put(`/api/chapters/${id}`)
    .set(await who())
    .send({ ...input(text, over), version });
}
async function saved(id: string, version: number, text: string, over: Record<string, unknown> = {}, who = alice) {
  const res = await save(id, version, text, over, who);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { version: number };
}
const list = async (id: string, who = alice, query = '') =>
  http()
    .get(`/api/chapters/${id}/versions${query}`)
    .set(await who());
const getVersion = async (id: string, n: number, who = alice) =>
  http()
    .get(`/api/chapters/${id}/versions/${n}`)
    .set(await who());
const restore = async (id: string, n: number, current: number, who = alice) =>
  http()
    .post(`/api/chapters/${id}/versions/${n}/restore?version=${current}`)
    .set(await who())
    .send();
async function uploaded(): Promise<string> {
  const res = await http()
    .post('/api/chapters/images')
    .set(await alice())
    .attach('file', makePng(), { filename: 'a.png', contentType: 'image/png' });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.imageId as string;
}
const textOf = (doc: { content: unknown }) =>
  ((doc.content as { blocks: { data: { text?: string } }[] }).blocks[0]?.data.text ?? '') as string;

// ------------------------------------------------------------------------------------------------- CH-042 history

describe('CH-042: every save writes the previous state to the history, in its transaction', () => {
  it('a save keeps the previous name, content, author and time as version N; the newest first; no content in the list', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2', { name: 'Lebka 2' });
    await saved(id, 2, 'Text 3', { name: 'Lebka 3' }, carol);
    const res = await list(id);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.page).toBe(0);
    expect(res.body.elements.map((e: { version: number; name: string }) => [e.version, e.name])).toEqual([
      [2, 'Lebka 2'],
      [1, 'Lebka'],
    ]);
    // version 2 was saved by alice (carol's save made version 3, the current one), version 1 by alice on create
    expect(res.body.elements[0].savedBy).toEqual({ id: 'alice', name: 'Alice Nováková' });
    expect(res.body.elements[0]).not.toHaveProperty('content');
    expect(Date.parse(res.body.elements[0].savedAt)).toBeGreaterThan(Date.parse(res.body.elements[1].savedAt) - 1);
    const one = await getVersion(id, 1);
    expect(one.status).toBe(200);
    expect(one.body).toMatchObject({ version: 1, name: 'Lebka', savedBy: { id: 'alice' } });
    expect(textOf(one.body)).toBe('Text 1');
    // after carol's save, the next save records version 3 as carol's
    await saved(id, 3, 'Text 4');
    expect((await list(id)).body.elements[0]).toMatchObject({
      version: 3,
      savedBy: { id: 'carol', name: 'Carol Správcová' },
    });
  });

  it('21 saves leave the 20 newest versions (2…21 of a chapter at version 22)', async () => {
    const id = await create();
    for (let v = 1; v <= 21; v++) await saved(id, v, `Text ${v + 1}`);
    expect(await versions().countDocuments({ chapterId: id })).toBe(MAX_CHAPTER_VERSIONS);
    const res = await list(id, alice, '?size=100');
    expect(res.body.total).toBe(20);
    expect(res.body.elements.map((e: { version: number }) => e.version)).toEqual(
      Array.from({ length: 20 }, (_, i) => 21 - i),
    );
    expect((await getVersion(id, 1)).status).toBe(404);
    expect((await getVersion(id, 2)).status).toBe(200);
  });

  it('paging: size and page over the newest first', async () => {
    const id = await create();
    for (let v = 1; v <= 5; v++) await saved(id, v, `Text ${v + 1}`);
    const res = await list(id, alice, '?page=1&size=2');
    expect(res.body).toMatchObject({ total: 5, page: 1 });
    expect(res.body.elements.map((e: { version: number }) => e.version)).toEqual([3, 2]);
    expect((await list(id, alice, '?size=0')).status).toBe(400);
  });

  it('a version older than 180 days is gone (TTL index, and filtered before the TTL monitor runs)', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    await saved(id, 2, 'Text 3');
    const stored = await versions().findOne({ chapterId: id, version: 1 });
    // kept for 180 days from the moment it stopped being the current state
    expect(stored!.expireAt!.getTime() - Date.now()).toBeGreaterThan(VERSION_TTL_MS - 60_000);
    expect(stored!.expireAt!.getTime() - Date.now()).toBeLessThanOrEqual(VERSION_TTL_MS);
    await versions().updateOne({ _id: stored!._id }, { $set: { expireAt: new Date(Date.now() - 1000) } });
    expect((await list(id)).body.elements.map((e: { version: number }) => e.version)).toEqual([2]);
    expect((await getVersion(id, 1)).status).toBe(404);
    const ttl = (await versions().indexes()).find((i) => i.key['expireAt'] === 1);
    expect(ttl?.expireAfterSeconds).toBe(0);
  });

  it('mutant (history outside the transaction): a save refused inside its transaction leaves no version', async () => {
    const id = await create();
    const published = await http()
      .post(`/api/chapters/${id}/publish`)
      .set(await alice())
      .send({ version: 1 });
    expect(published.status).toBe(200);
    // the model is unpublished meanwhile: the save of the published chapter is refused in its transaction
    models.get('m-pub')!.published = false;
    const res = await save(id, 2, 'Text 2');
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('MODEL_NOT_PUBLISHED');
    expect(await versions().countDocuments({ chapterId: id })).toBe(0);
    // a conflict too: nothing is written
    expect((await save(id, 1, 'Text 2')).status).toBe(409);
    expect(await versions().countDocuments({ chapterId: id })).toBe(0);
  });

  it('publishing, unpublishing and an owner change do not add versions (they are not saves of the content)', async () => {
    const id = await create();
    await http()
      .post(`/api/chapters/${id}/publish`)
      .set(await alice())
      .send({ version: 1 });
    await http()
      .post(`/api/chapters/${id}/unpublish`)
      .set(await alice())
      .send({ version: 2 });
    expect(await versions().countDocuments({ chapterId: id })).toBe(0);
    await saved(id, 3, 'Text 2');
    expect((await list(id)).body.elements.map((e: { version: number }) => e.version)).toEqual([3]);
  });

  it('deleting the chapter deletes its history in the same transaction', async () => {
    const id = await create();
    const other = await create();
    await saved(id, 1, 'Text 2');
    await saved(id, 2, 'Text 3');
    await saved(other, 1, 'Jiná');
    const stale = await http()
      .delete(`/api/chapters/${id}?version=2`)
      .set(await alice());
    expect(stale.status).toBe(409);
    expect(await versions().countDocuments({ chapterId: id })).toBe(2);
    const res = await http()
      .delete(`/api/chapters/${id}?version=3`)
      .set(await alice());
    expect(res.status).toBe(204);
    expect(await versions().countDocuments({ chapterId: id })).toBe(0);
    expect(await versions().countDocuments({ chapterId: other })).toBe(1);
    expect((await list(id)).status).toBe(404);
  });
});

// ------------------------------------------------------------------------------------------------- CH-043 restore

describe('CH-043: restore = a save of the old name and content through the same validation, over the current version', () => {
  it('restore v1 over the current v3 → v4 with v1’s name and content; state, models and grants unchanged; audit, event, history', async () => {
    const id = await create({ name: 'Původní' });
    await saved(id, 1, 'Text 2', { name: 'Druhá' });
    await http()
      .post(`/api/chapters/${id}/publish`)
      .set(await alice())
      .send({ version: 2 });
    const before = await chapters().findOne({ _id: id });
    const res = await restore(id, 1, 3);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id, version: 4, name: 'Původní', state: 'published', mainModelId: 'm-pub' });
    expect(textOf(res.body)).toBe('Text 1');
    const after = await chapters().findOne({ _id: id });
    expect(after!.accessGrants).toEqual(before!.accessGrants);
    expect(after!.description).toBe(before!.description);
    // the replaced state (v3) is in the history now, with the published v2 content
    const v3 = await getVersion(id, 3);
    expect(v3.status).toBe(200);
    expect(v3.body.name).toBe('Druhá');
    const audit = log.lines().filter((l) => l['event.action'] === 'chapter.restore' && l['mish.entity.id'] === id);
    expect(audit.map((l) => l['event.outcome'])).toEqual(['success']);
    const events = await t.db
      .collection<OutboxDocument>(OUTBOX_COLLECTION)
      .find({ 'envelope.aggregate.id': id, 'envelope.type': 'ChapterUpdated' })
      .toArray();
    expect(events.map((e) => (e.envelope.data as { version: number }).version)).toContain(4);
  });

  it('over an old version → 409 VERSION_CONFLICT with currentVersion, nothing changes, no version added', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    await saved(id, 2, 'Text 3');
    const res = await restore(id, 1, 2);
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'VERSION_CONFLICT', params: { currentVersion: 3 } });
    expect((await chapters().findOne({ _id: id }))!.version).toBe(3);
    expect(await versions().countDocuments({ chapterId: id })).toBe(2);
  });

  it('a version that is not in the history (the current one, never saved, trimmed) → 404', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    expect((await restore(id, 2, 2)).status).toBe(404);
    expect((await restore(id, 7, 2)).status).toBe(404);
    expect((await getVersion(id, 2)).status).toBe(404);
    expect((await getVersion(id, 0)).status).toBe(400);
    expect((await restore(id, 1, 0)).status).toBe(400);
  });

  it('mutant (restore bypasses validation): an area link the model no longer has → 422, nothing written', async () => {
    const id = await create({ content: { blocks: [para('p1', `Viz ${link('#ff0000')}.`)] } });
    await saved(id, 1, 'Bez odkazu');
    // the model changed: the area of the old link is gone
    models.get('m-pub')!.areas = modelAreas({ t1: ['#0000ff'] });
    const res = await restore(id, 1, 2);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CONTENT_INVALID');
    expect(res.body.errors[0].code).toBe('AREA_LINK_MISSING');
    expect((await chapters().findOne({ _id: id }))!.version).toBe(2);
  });

  it('a published chapter whose model was unpublished: restore → 422 MODEL_NOT_PUBLISHED (as updateChapter)', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    await http()
      .post(`/api/chapters/${id}/publish`)
      .set(await alice())
      .send({ version: 2 });
    models.get('m-pub')!.published = false;
    const res = await restore(id, 1, 3);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('MODEL_NOT_PUBLISHED');
  });

  it('subchapter models stay for the headings the restored content still has; the others are dropped', async () => {
    const twoHeadings = {
      blocks: [para('p1', 'Úvod'), h('h1', 1, 'Mozkovna'), para('p2', 'A'), h('h2', 1, 'Spodina')],
    };
    const id = await create({ content: twoHeadings });
    const oneHeading = { blocks: [para('p1', 'Úvod'), h('h1', 1, 'Mozkovna'), para('p2', 'B')] };
    await saved(id, 1, '', {
      content: { blocks: [...oneHeading.blocks, h('h3', 1, 'Nová')] },
      subchapterModels: [
        { headingBlockId: 'h1', modelId: 'm-pub2' },
        { headingBlockId: 'h3', modelId: 'm-pub2' },
      ],
    });
    const res = await restore(id, 1, 2);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.subchapterModels).toEqual([{ headingBlockId: 'h1', modelId: 'm-pub2' }]);
  });
});

// --------------------------------------------------------------------------------------------- CH-044 who may

describe('CH-044: the history and restore are the owner’s and the admin’s only', () => {
  it('dana (another teacher) → 403 on alice’s history, version and restore; bart (student) → 403 ROLE_REQUIRED; carol (admin) → 200', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    for (const res of [await list(id, dana), await getVersion(id, 1, dana), await restore(id, 1, 2, dana)]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('NOT_PERMITTED');
    }
    for (const res of [await list(id, bart), await getVersion(id, 1, bart), await restore(id, 1, 2, bart)]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ROLE_REQUIRED');
    }
    expect((await chapters().findOne({ _id: id }))!.version).toBe(2);
    expect((await list(id, carol)).status).toBe(200);
    expect((await getVersion(id, 1, carol)).status).toBe(200);
    expect((await restore(id, 1, 2, carol)).status).toBe(200);
  });

  it('round 2 (DEVCR MINOR-2): a version is looked up within its own chapter; dana asking her chapter for alice’s version number → 404, no content', async () => {
    const alices = await create({ name: 'Alicina kapitola', content: { blocks: [para('p1', 'Tajemství Alice')] } });
    await saved(alices, 1, 'Tajný text Alice');
    expect(await versions().countDocuments({ chapterId: alices, version: 1 })).toBe(1);
    // dana's own chapter has no history: version 1 exists only in alice's chapter
    const danas = await create({ name: 'Danina kapitola' }, dana);
    for (const res of [await getVersion(danas, 1, dana), await restore(danas, 1, 1, dana)]) {
      expect(res.status, JSON.stringify(res.body)).toBe(404);
      expect(JSON.stringify(res.body)).not.toContain('Tajemství');
    }
    expect((await list(danas, dana)).body.elements).toEqual([]);
    const after = (await chapters().findOne({ _id: danas }))!;
    expect(after.version).toBe(1);
    expect(after.name).toBe('Danina kapitola');
  });

  it('a chapter that does not exist → 404, whoever asks', async () => {
    expect((await list('nope', alice)).status).toBe(404);
    expect((await getVersion('nope', 1, carol)).status).toBe(404);
    expect((await restore('nope', 1, 1, alice)).status).toBe(404);
  });
});

// ----------------------------------------------------------------------------------------- CH-045 images in history

describe('CH-045: an image used only by the history is not cleaned up; restoring brings it back', () => {
  const later = (hours: number) => () => new Date(Date.now() + hours * 3600_000);
  const run = (hours: number) => imageCleanupTask(later(hours)).run({ db: t.db, signal: new AbortController().signal });

  it('removed from the content but kept by v1 → kept by the cleanup; after v1 expires → deleted', async () => {
    const kept = await uploaded();
    const id = await create({ content: { blocks: [para('p1', 'Lebka.'), imageBlock('i1', kept)] } });
    await saved(id, 1, 'Bez obrázku');
    expect((await images().findOne({ _id: kept }))!.chapterIds).toEqual([]);
    expect(await run(25)).toBe(0);
    expect(await images().findOne({ _id: kept })).not.toBeNull();
    // the version expires: the image is unused for good
    await versions().updateMany({ chapterId: id }, { $set: { expireAt: new Date(Date.now() - 1000) } });
    expect(await run(25)).toBe(1);
    expect(await images().findOne({ _id: kept })).toBeNull();
  });

  it('restore of a version with an image only the history keeps: the image is linked again (also for the admin)', async () => {
    const kept = await uploaded();
    const id = await create({ content: { blocks: [para('p1', 'Lebka.'), imageBlock('i1', kept)] } });
    await saved(id, 1, 'Bez obrázku');
    const res = await restore(id, 1, 2, carol);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await images().findOne({ _id: kept }))!.chapterIds).toEqual([id]);
  });

  it('round 2 (DEVCR MINOR-1): the cleanup pages past 550 history-held candidates and deletes the 60 free ones behind them', async () => {
    const old = new Date(Date.now() - 72 * 3600_000);
    const hex = (n: number) => n.toString(16).padStart(24, '0');
    // more held candidates than one page (BATCH 500), the free ones sorted after them
    const docs = Array.from({ length: 610 }, (_, i) => ({
      _id: hex(i + 1),
      contentType: 'image/png' as const,
      width: 1,
      height: 1,
      bytes: 1,
      sha256: 'x',
      uploaderId: 'alice',
      created: old,
      chapterIds: [],
      releasedAt: old,
      origin: { type: 'upload' },
    }));
    await images().insertMany(docs as never);
    const heldIds = docs.slice(0, 550).map((d) => d._id);
    await versions().insertOne({
      _id: 'cX:1',
      chapterId: 'cX',
      version: 1,
      name: 'x',
      content: { blocks: [] },
      imageIds: heldIds,
      savedBy: 'alice',
      savedAt: new Date(),
      expireAt: new Date(Date.now() + 3600_000),
    } as never);
    expect(await imageCleanupTask().run({ db: t.db, signal: new AbortController().signal })).toBe(60);
    expect(await images().countDocuments({})).toBe(550);
    expect(await images().countDocuments({ _id: { $in: heldIds } })).toBe(550);
  }, 60_000);

  it('the cleanup still deletes other unused images while history-held ones fill its batch', async () => {
    const held = await uploaded();
    const id = await create({ content: { blocks: [para('p1', 'Lebka.'), imageBlock('i1', held)] } });
    await saved(id, 1, 'Bez obrázku');
    const loose = await uploaded();
    expect(await run(25)).toBe(1);
    expect(await images().findOne({ _id: loose })).toBeNull();
    expect(await images().findOne({ _id: held })).not.toBeNull();
  });
});

// ------------------------------------------------------------------------- #347 history preview of history-only images

describe('#347 (CH-044): an image only the history holds can be read by whoever may read that history', () => {
  const image = async (imageId: string, who: () => Promise<Record<string, string>>) =>
    http()
      .get(`/api/chapters/images/${imageId}`)
      .set(await who());
  const erin = () => auth('erin', ['teacher']);
  /** alice uploads the image, it is in v1 only; then erin becomes the owner (she never uploaded it). */
  async function historyOnly(): Promise<{ id: string; kept: string }> {
    const kept = await uploaded();
    const id = await create({ content: { blocks: [para('p1', 'Lebka.'), imageBlock('i1', kept)] } });
    await saved(id, 1, 'Bez obrázku');
    expect((await images().findOne({ _id: kept }))!.chapterIds).toEqual([]);
    await chapters().updateOne({ _id: id }, { $set: { ownerId: 'erin' } });
    return { id, kept };
  }

  it('the admin and the current owner who did not upload it → 200 with the image', async () => {
    const { id, kept } = await historyOnly();
    expect((await getVersion(id, 1, erin)).status).toBe(200);
    for (const who of [carol, erin]) {
      const res = await image(kept, who);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(res.headers['content-type']).toBe('image/png');
    }
  });

  it('another teacher who is not the owner → 404 as today (D7), even when the chapter is readable for her (Q10 A)', async () => {
    const { id, kept } = await historyOnly();
    expect(
      (
        await http()
          .get(`/api/chapters/${id}`)
          .set(await dana())
      ).status,
    ).toBe(200);
    const res = await image(kept, dana);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
  });

  it('ADR 0010 R106 (#394): a co-author (edit) reads the history and its image; `share` does not → 404', async () => {
    const { id, kept } = await historyOnly();
    await chapters().updateOne({ _id: id }, { $set: { collaborators: [{ userId: 'dana', right: 'share' }] } });
    expect((await image(kept, dana)).status).toBe(404);
    expect((await getVersion(id, 1, dana)).status).toBe(403);
    await chapters().updateOne({ _id: id }, { $set: { collaborators: [{ userId: 'dana', right: 'edit' }] } });
    expect((await getVersion(id, 1, dana)).status).toBe(200);
    const res = await image(kept, dana);
    expect([res.status, res.headers['content-type']]).toEqual([200, 'image/png']);
  });

  it('a student → 404, even for a published chapter granted to every signed-in user', async () => {
    const { id, kept } = await historyOnly();
    await chapters().updateOne(
      { _id: id },
      {
        $set: {
          state: 'published',
          accessGrants: [
            {
              id: 'g1',
              target: { type: 'all-authenticated' },
              validFrom: null,
              validTo: null,
              origin: { type: 'direct' },
              creatorId: 'erin',
              created: new Date(),
            },
          ],
        },
      },
    );
    expect(
      (
        await http()
          .get(`/api/chapters/${id}`)
          .set(await bart())
      ).status,
    ).toBe(200);
    // round 2 (DEVCR MINOR-1): no history right at all → no versions query
    const queried: string[] = [];
    const spies = (['find', 'findOne', 'distinct', 'countDocuments', 'aggregate'] as const).map((m) => {
      const original = Collection.prototype[m] as (...args: unknown[]) => unknown;
      return vi.spyOn(Collection.prototype, m).mockImplementation(function (this: Collection, ...args: unknown[]) {
        queried.push(`${this.collectionName}.${m}`);
        return original.apply(this, args);
      } as never);
    });
    let res: request.Response;
    try {
      res = await image(kept, bart);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NOT_FOUND');
    expect(queried).toContain(`${CHAPTER_IMAGES_COLLECTION}.findOne`);
    expect(queried.filter((q) => q.startsWith(`${CHAPTER_VERSIONS_COLLECTION}.`))).toEqual([]);
  });

  it('an image in no live version → 404 for the admin (unused, and held only by an expired version)', async () => {
    const loose = await uploaded();
    expect((await image(loose, carol)).status).toBe(404);
    const { id, kept } = await historyOnly();
    await versions().updateMany({ chapterId: id }, { $set: { expireAt: new Date(Date.now() - 1000) } });
    expect((await image(kept, carol)).status).toBe(404);
    expect((await image(kept, erin)).status).toBe(404);
  });

  it('an image in the history of chapter A, asked for by the owner of chapter B (with its own history) → 404', async () => {
    const { kept } = await historyOnly();
    const danas = await create({ name: 'Danina kapitola' }, dana);
    await saved(danas, 1, 'Text 2', {}, dana);
    expect(await versions().countDocuments({ chapterId: danas })).toBe(1);
    expect((await image(kept, dana)).status).toBe(404);
  });

  it('round 2 (DEVCR MINOR-2): the holders are read on the imageIds index with only chapterId returned', async () => {
    const { kept } = await historyOnly();
    const cursor = chaptersHoldingInHistory(t.db, kept);
    expect(await cursor.toArray()).toEqual([{ chapterId: expect.any(String) }]);
    const plan = JSON.stringify(await chaptersHoldingInHistory(t.db, kept).explain('queryPlanner'));
    expect(plan).toContain('IXSCAN');
    expect(plan).toContain('"indexName":"imageIds"');
    expect(plan).not.toContain('COLLSCAN');
  });

  it('round 2 (DEVCR MINOR-2): the permitted chapter is found behind a full batch of other holders', async () => {
    const { id, kept } = await historyOnly();
    // the real version goes behind more than one batch of versions of other (missing / foreign) chapters
    const real = (await versions().findOne({ chapterId: id }))!;
    await versions().deleteOne({ _id: real._id });
    const expireAt = new Date(Date.now() + 3600_000);
    await versions().insertMany(
      Array.from({ length: HISTORY_HOLDERS_BATCH + 20 }, (_, i) => ({
        _id: `other${i}:1`,
        chapterId: `other${i}`,
        version: 1,
        name: 'x',
        content: { blocks: [] },
        imageIds: [kept],
        savedBy: 'alice',
        savedAt: new Date(),
        expireAt,
      })) as never,
    );
    await versions().insertOne(real);
    expect((await image(kept, erin)).status).toBe(200);
    expect((await image(kept, carol)).status).toBe(200);
    expect((await image(kept, dana)).status).toBe(404);
  });

  it('a chapter save still cannot use a history-only image it does not own (CH-033 unchanged; restore has its own bypass)', async () => {
    const { kept } = await historyOnly();
    const danas = await create({ name: 'Danina kapitola' }, dana);
    const res = await save(danas, 1, 'Text', { content: { blocks: [para('p1', 'x'), imageBlock('i1', kept)] } }, carol);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.errors[0].code).toBe('IMAGE_NOT_FOUND');
  });
});

// ------------------------------------------------------------------------------- what a version holds and says

const named = async (id: string, n: number, label: string | null, who = alice) =>
  http()
    .put(`/api/chapters/${id}/versions/${n}/label`)
    .set(await who())
    .send({ label });

describe('CH-042: a version holds everything the chapter keeps with its content', () => {
  it('description, default model, subchapter models and main areas of the replaced state', async () => {
    const content = { blocks: [para('p1', 'Úvod'), h('h1', 1, 'Mozkovna')] };
    const mainAreas = [{ headingBlockId: null, textureId: 't1', areaId: areaIdOf('#ff0000') }];
    const subchapterModels = [{ headingBlockId: 'h1', modelId: 'm-pub2' }];
    const id = await create({ content, mainAreas, subchapterModels, description: 'Starý popis' });
    await saved(id, 1, 'x', { mainModelId: 'm-pub2', description: null });
    const res = await getVersion(id, 1);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      description: 'Starý popis',
      mainModelId: 'm-pub',
      subchapterModels,
      mainAreas,
      label: null,
      changes: null,
    });
  });
});

describe('CH-079: a save stores what it changed against the previous state', () => {
  const facts = { changes: 1, subchapters: 1, wordsAdded: 1, wordsRemoved: 0, wordsApproximate: false };

  it('the current state carries the summary of its save and keeps it in the history; the first save has none', async () => {
    const id = await create();
    let res = await list(id);
    expect(res.body.current).toMatchObject({
      version: 1,
      changes: null,
      savedBy: { id: 'alice', name: 'Alice Nováková' },
    });
    await saved(id, 1, 'Text 1 navíc', {}, carol);
    res = await list(id);
    expect(res.body.current).toMatchObject({
      version: 2,
      name: 'Lebka',
      changes: facts,
      savedBy: { id: 'carol', name: 'Carol Správcová' },
    });
    expect(Date.parse(res.body.current.savedAt)).toBeGreaterThan(0);
    expect(res.body.total).toBe(1);
    await saved(id, 2, 'Text 1 navíc');
    res = await list(id);
    expect(res.body.elements.map((e: { changes: unknown }) => e.changes)).toEqual([facts, null]);
    expect(res.body.current.changes).toMatchObject({ changes: 0, subchapters: 0 });
    expect((await getVersion(id, 2)).body.changes).toEqual(facts);
  });

  it('a subchapter model and a renamed chapter count as changes; a restore counts too', async () => {
    const content = { blocks: [h('h1', 1, 'Mozkovna')] };
    const id = await create({ content });
    await saved(id, 1, '', {
      content,
      name: 'Lebka 2',
      subchapterModels: [{ headingBlockId: 'h1', modelId: 'm-pub2' }],
    });
    expect((await list(id)).body.current.changes).toMatchObject({ changes: 2, subchapters: 1 });
    expect((await restore(id, 1, 2)).status).toBe(200);
    // the restore keeps the model of the heading (CH-043): only the name changes back
    expect((await list(id)).body.current.changes).toMatchObject({ changes: 1, subchapters: 0 });
  });

  it('a summary that cannot be counted does not fail the save', async () => {
    const id = await create();
    const failing = vi.spyOn(summaries, 'saveChanges').mockImplementationOnce(() => {
      throw new Error('boom');
    });
    await saved(id, 1, 'Text 2');
    expect(failing).toHaveBeenCalledOnce();
    failing.mockRestore();
    expect((await list(id)).body.current.changes).toBeNull();
  });
});

describe('CH-080: naming a version', () => {
  it('names a version of the history and the current one, trimmed; null takes the name away; nothing is saved', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    const before = (await chapters().findOne({ _id: id }))!;
    const old = await named(id, 1, '  Před zkouškou  ');
    expect(old.status, JSON.stringify(old.body)).toBe(200);
    expect(old.body).toMatchObject({ version: 1, label: 'Před zkouškou', savedBy: { name: 'Alice Nováková' } });
    expect((await named(id, 2, 'Současná', carol)).body).toMatchObject({ version: 2, label: 'Současná' });
    const after = (await chapters().findOne({ _id: id }))!;
    expect([after.version, after.updated]).toEqual([before.version, before.updated]);
    let res = await list(id);
    expect(res.body.elements[0].label).toBe('Před zkouškou');
    expect(res.body.current.label).toBe('Současná');
    // the name goes to the history with its state; the new current state has none
    await saved(id, 2, 'Text 3');
    res = await list(id);
    expect(res.body.elements.map((e: { label: unknown }) => e.label)).toEqual(['Současná', 'Před zkouškou']);
    expect(res.body.current.label).toBeNull();
    expect((await versions().findOne({ chapterId: id, version: 2 }))!.expireAt).toBeNull();
    expect((await named(id, 1, null)).body.label).toBeNull();
    const cleared = (await versions().findOne({ chapterId: id, version: 1 }))!;
    expect(cleared.expireAt!.getTime()).toBe(cleared.replacedAt.getTime() + VERSION_TTL_MS);
    const audit = log
      .lines()
      .filter((l) => l['event.action'] === 'chapter.version-label' && l['mish.entity.id'] === id);
    expect(audit).toHaveLength(3);
  });

  it('a name of only spaces or over 80 characters → 400; a version the chapter does not have → 404', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    for (const label of ['   ', 'x'.repeat(81)]) expect((await named(id, 1, label)).status).toBe(400);
    expect((await named(id, 1, 'x'.repeat(80))).status).toBe(200);
    expect((await named(id, 3, 'x')).status).toBe(404);
    expect((await named('nope', 1, 'x')).status).toBe(404);
    await versions().updateOne({ chapterId: id }, { $set: { expireAt: new Date(Date.now() - 1000), label: null } });
    expect((await named(id, 1, 'x')).status).toBe(404);
  });

  it('who may read the history may name: a co-author yes; another teacher, `share` and a student 403', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    for (const who of [dana, bart]) expect((await named(id, 1, 'x', who)).status).toBe(403);
    await chapters().updateOne({ _id: id }, { $set: { collaborators: [{ userId: 'dana', right: 'share' }] } });
    expect((await named(id, 1, 'x', dana)).status).toBe(403);
    await chapters().updateOne({ _id: id }, { $set: { collaborators: [{ userId: 'dana', right: 'edit' }] } });
    expect((await named(id, 1, 'x', dana)).status).toBe(200);
  });

  it('control and invisible characters are left out as in display names; a name of nothing else → 400', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    const res = await named(id, 1, '\u202EPřed\u0000\n\tzkouškou\u2066\u200B');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.label).toBe('Před zkouškou');
    for (const label of ['\u200B', '\u0000', '\u202E\u2066', ' \n\t ']) {
      expect((await named(id, 1, label)).status, JSON.stringify(label)).toBe(400);
    }
    expect((await list(id)).body.elements[0].label).toBe('Před zkouškou');
  });

  it('T-B7-15: the right taken away between the guard and the naming → 403, nothing named, audited as denied', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    await chapters().updateOne({ _id: id }, { $set: { collaborators: [{ userId: 'dana', right: 'edit' }] } });
    const original = Collection.prototype.findOneAndUpdate;
    const revoking = vi.spyOn(Collection.prototype, 'findOneAndUpdate').mockImplementationOnce(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      await chapters().updateOne({ _id: id }, { $set: { collaborators: [] } });
      return (original as (...a: unknown[]) => Promise<never>).apply(this, args);
    });
    const res = await named(id, 1, 'x', dana);
    revoking.mockRestore();
    expect(res.status, JSON.stringify(res.body)).toBe(403);
    expect(res.body.code).toBe('NOT_PERMITTED');
    expect((await versions().findOne({ chapterId: id, version: 1 }))!.label).toBeNull();
    const audit = log
      .lines()
      .filter((l) => l['event.action'] === 'chapter.version-label' && l['mish.entity.id'] === id);
    expect(audit.map((l) => l['event.outcome'])).toEqual(['denied']);
  });

  /** A chapter at version 12 (history 1…11) with versions 1…9 and the current one named. */
  async function full(): Promise<string> {
    const id = await create();
    for (let v = 1; v <= 11; v++) await saved(id, v, `Text ${v + 1}`);
    for (let v = 1; v <= 9; v++) expect((await named(id, v, `V${v}`)).status).toBe(200);
    expect((await named(id, 12, 'Teď')).status).toBe(200);
    return id;
  }

  it(`at most ${MAX_NAMED_VERSIONS}, the current one included; renaming and clearing still work`, async () => {
    const id = await full();
    const refused = await named(id, 10, 'x');
    expect(refused.status).toBe(422);
    expect(refused.body.errors).toEqual([
      { pointer: '/label', code: 'VERSION_LABEL_LIMIT_REACHED', params: { maxNamedVersions: 10 } },
    ]);
    expect((await named(id, 1, 'Jinak')).status).toBe(200);
    expect((await named(id, 12, 'Jinak')).status).toBe(200);
    expect((await named(id, 12, null)).status).toBe(200);
    expect((await named(id, 10, 'x')).status).toBe(200);
    expect((await named(id, 12, 'x')).status).toBe(422);
    // a version the chapter does not have is not found, limit reached or not
    expect((await named(id, 99, 'x')).status).toBe(404);
  });

  it('namings at the same time do not pass the limit', async () => {
    const id = await full();
    expect((await named(id, 12, null)).status).toBe(200);
    const results = await Promise.all([named(id, 10, 'a'), named(id, 11, 'b'), named(id, 12, 'c')]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 422, 422]);
    const now = (await chapters().findOne({ _id: id }))!;
    const count = await versions().countDocuments({ chapterId: id, label: { $type: 'string' } });
    expect(count + (now.savedLabel ? 1 : 0)).toBe(MAX_NAMED_VERSIONS);
  });

  it('a named version outlives the 20 and the 180 days, and does not use up the 20; without a name it is trimmed', async () => {
    const kept = await uploaded();
    const id = await create({ content: { blocks: [para('p1', 'Lebka.'), imageBlock('i1', kept)] } });
    await saved(id, 1, 'Text 2');
    await named(id, 1, 'Ponechat');
    for (let v = 2; v <= 22; v++) await saved(id, v, `Text ${v + 1}`);
    let res = await list(id, alice, '?size=30');
    expect(res.body.total).toBe(21);
    expect(res.body.elements.map((e: { version: number }) => e.version)).toEqual([
      ...Array.from({ length: 20 }, (_, i) => 22 - i),
      1,
    ]);
    // far past 180 days: the name keeps it, and its image
    const later = () => new Date(Date.now() + VERSION_TTL_MS + 48 * 3600_000);
    await imageCleanupTask(later).run({ db: t.db, signal: new AbortController().signal });
    expect(await images().findOne({ _id: kept })).not.toBeNull();
    expect(await findVersion(t.db, id, 1, later())).not.toBeNull();
    await named(id, 1, null);
    expect(await findVersion(t.db, id, 1, later())).toBeNull();
    await saved(id, 23, 'Text 24');
    res = await list(id, alice, '?size=30');
    expect(res.body.total).toBe(20);
    expect((await getVersion(id, 1)).status).toBe(404);
  });

  it('deleting the chapter deletes its named versions too', async () => {
    const id = await create();
    await saved(id, 1, 'Text 2');
    await named(id, 1, 'Ponechat');
    await http()
      .delete(`/api/chapters/${id}?version=2`)
      .set(await alice());
    expect(await versions().countDocuments({ chapterId: id })).toBe(0);
  });
});
