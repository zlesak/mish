import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { GridFSBucket, ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { parse } from 'yaml';
import { loadMatrix, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { FlagsModule } from '../../../src/modules/flags';
import { CHAPTERS_COLLECTION } from '../../../src/modules/chapters/chapter';
import { CHAPTER_IMAGES_BUCKET, CHAPTER_IMAGES_COLLECTION } from '../../../src/modules/chapters/images/image';
import { ChaptersModule } from '../../../src/modules/chapters/index';
import { ChapterTextSearch } from '../../../src/modules/chapters/ports';
import { PUBLIC_SAMPLE_COLLECTION } from '../../../src/modules/chapters/sample/sample';

// CH-078: the one chapter someone without an account may read, with the real `models` module: what is public, what
// ends it and what is refused.

// The `models` module's collections, as the fixtures write them (AR-03: its insides are not imported).
const FILES_BUCKET = 'models_files';
const MODELS_COLLECTION = 'models_models';
const UPLOADS_COLLECTION = 'models_uploads';

const repoRoot = path.resolve(__dirname, '../../../../..');

@Global()
@Module({
  providers: [
    { provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } satisfies ChapterTextSearch },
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
  await runMigrations({ url: t.url });
  issuer = await createTestIssuer();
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
  }).compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});

const http = () => request(app.getHttpServer());
const as = (sub: string, roles: string[]) => async () => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const alice = as('alice', ['teacher']);
const bart = as('bart', ['student']);
const carol = as('carol', ['admin']);

// ---------------------------------------------------------------------------------------------------------- fixtures

async function file(bucketName: string, bytes: string, id = new ObjectId()): Promise<string> {
  const upload = new GridFSBucket(t.db, { bucketName }).openUploadStreamWithId(id, 'f.bin', {
    metadata: { sha256: 'a'.repeat(64) },
  });
  await new Promise<void>((resolve, reject) => {
    upload.on('finish', () => resolve()).on('error', reject);
    upload.end(bytes);
  });
  return id.toHexString();
}

interface Model {
  id: string;
  original: string;
  viewer: string;
  texture: string;
  mask: string;
}

async function model(name: string, state: 'published' | 'draft' = 'published'): Promise<Model> {
  const _id = new ObjectId();
  const id = _id.toHexString();
  const [original, viewer, texture, mask] = await Promise.all(
    ['original', `viewer-${name}`, 'texture', 'mask'].map((bytes) => file(FILES_BUCKET, bytes)),
  );
  const node = (fileId: string) => ({ id: fileId, name: 'secret-name.obj', relatedFiles: [] });
  await t.db
    .collection(UPLOADS_COLLECTION)
    .insertOne({ _id: new ObjectId(viewer), ownerId: 'alice', key: viewer, fileType: 'glb' } as never);
  const stored = (textureFileId: string, isPrimary: boolean) => ({
    id: textureFileId,
    name: isPrimary ? 'Povrch' : 'Oblasti',
    textureFileId,
    modelId: id,
    isPrimary,
    csvContent: isPrimary ? null : '#ff0000;Hlavice',
    fileName: 'secret-name.png',
    areas: isPrimary ? [] : [{ areaId: 'area-1', color: '#ff0000', name: 'Hlavice' }],
  });
  await t.db.collection(MODELS_COLLECTION).insertOne({
    _id,
    name,
    nameKey: name.toLowerCase(),
    description: 'thumbnail',
    studentDescription: null,
    state,
    processingState: 'ready',
    processingOperationId: null,
    creatorId: 'alice',
    creatorName: 'Alice',
    ownerId: 'alice',
    created: new Date(),
    updated: new Date(),
    version: 1,
    files: node(original!),
    fileIds: [original, viewer, texture, mask],
    viewerFileId: viewer,
    mainTexture: stored(texture!, true),
    otherTextures: [stored(mask!, false)],
    hasTextures: true,
    usage: { chapters: [] },
    origin: { author: 'Anatomy Institute', source: null, license: 'CC BY 4.0' },
  });
  return { id, original: original!, viewer: viewer!, texture: texture!, mask: mask! };
}

async function image(bytes: string): Promise<string> {
  const id = await file(CHAPTER_IMAGES_BUCKET, bytes);
  await t.db.collection(CHAPTER_IMAGES_COLLECTION).insertOne({
    _id: id,
    contentType: 'image/png',
    width: 1,
    height: 1,
    bytes: bytes.length,
    sha256: 'b'.repeat(64),
    uploaderId: 'alice',
    created: new Date(),
    chapterIds: [],
    origin: 'upload',
  } as never);
  return id;
}

const paragraph = { id: 'p1', type: 'paragraph', data: { text: 'Text.' } };
const picture = (imageId: string) => ({
  id: 'i1',
  type: 'image',
  data: { file: { imageId }, alt: 'Obrázek', caption: '' },
});

async function chapter(mainModelId: string, blocks: unknown[] = [paragraph], name = 'Femur') {
  const created = await http()
    .post('/api/chapters')
    .set(await alice())
    .send({ name, description: 'Popis', content: { blocks }, mainModelId, subchapterModels: [] });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.id as string;
}
const publish = async (id: string, version = 1) =>
  http()
    .post(`/api/chapters/${id}/publish`)
    .set(await alice())
    .send({ version });
async function published(mainModelId: string, blocks?: unknown[], name?: string) {
  const id = await chapter(mainModelId, blocks, name);
  expect((await publish(id)).status).toBe(200);
  return id;
}
const mark = async (id: string, body: unknown = { version: 2, rightsConfirmed: true }, who = carol) =>
  http()
    .put(`/api/chapters/${id}/public-sample`)
    .set(await who())
    .send(body as object);
const available = async () => (await http().get('/api/public-sample/status')).body.available as boolean;

let femur: Model;
let other: Model;

beforeEach(async () => {
  for (const c of [CHAPTERS_COLLECTION, PUBLIC_SAMPLE_COLLECTION, MODELS_COLLECTION, CHAPTER_IMAGES_COLLECTION])
    await t.db.collection(c).deleteMany({});
  femur = await model('Femur');
  other = await model('Pelvis');
});

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true).addFormat('binary', true);
for (const name of ['common.yaml', 'chapter.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${name}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', name), 'utf8')),
  });
}
const expectShape = (name: string, body: unknown) => {
  const validate = ajv.getSchema(`https://mish.test/api/chapter.yaml#/components/schemas/${name}`)!;
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
};

// ------------------------------------------------------------------------------------------------------------- tests

const fileUrl = (modelId: string, fileId: string) => `/api/public-sample/models/${modelId}/files/${fileId}`;
const imageUrl = (id: string) => `/api/public-sample/images/${id}`;

async function expectNothingPublic(m: Model, imageId?: string) {
  expect(await available()).toBe(false);
  expect((await http().get('/api/public-sample')).status).toBe(404);
  expect((await http().get(fileUrl(m.id, m.viewer))).status).toBe(404);
  if (imageId) expect((await http().get(imageUrl(imageId))).status).toBe(404);
}

describe('CH-078: the public sample chapter', () => {
  it('nothing is public without a marked chapter', async () => {
    const pictureId = await image('png-bytes');
    await published(femur.id, [paragraph, picture(pictureId)]);
    await expectNothingPublic(femur, pictureId);
  });

  it('the marked chapter is read without a token: its own shape, its pictures and its model files, never stored', async () => {
    const pictureId = await image('png-bytes');
    const id = await published(femur.id, [paragraph, picture(pictureId)]);
    const marked = await mark(id);
    expect(marked.status, JSON.stringify(marked.body)).toBe(200);
    expectShape('PublicSampleMark', marked.body);

    const res = await http().get('/api/public-sample');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expectShape('PublicSample', res.body);
    expect(Object.keys(res.body).sort()).toEqual(
      ['content', 'description', 'mainAreas', 'mainModelId', 'models', 'name', 'subchapterModels'].sort(),
    );
    expect(res.body.models).toHaveLength(1);
    expect(Object.keys(res.body.models[0]).sort()).toEqual(
      ['fileId', 'id', 'mainTexture', 'name', 'orientation', 'origin', 'otherTextures'].sort(),
    );
    expect(res.body.models[0].mainTexture).toEqual({ textureFileId: femur.texture });
    expect(res.body.models[0].otherTextures[0].areas).toEqual([{ areaId: 'area-1', color: '#ff0000' }]);
    expect(res.body.models[0]).toMatchObject({
      id: femur.id,
      fileId: femur.viewer,
      origin: { author: 'Anatomy Institute', license: 'CC BY 4.0' },
    });
    // No person, no internal field, no uploaded file name anywhere in the answer.
    expect(res.text).not.toMatch(/alice|Alice|ownerId|creator|secret-name|thumbnail|accessGrants|version/);

    for (const fileId of [femur.viewer, femur.texture, femur.mask]) {
      const download = await http().get(fileUrl(femur.id, fileId));
      expect(download.status).toBe(200);
      expect(download.headers['cache-control']).toBe('no-store');
      expect(download.headers['content-disposition']).toBe('attachment');
    }
    const shown = await http().get(imageUrl(pictureId));
    expect(shown.status).toBe(200);
    expect(shown.headers['content-type']).toBe('image/png');
    expect(shown.headers['cache-control']).toBe('no-store');
  });

  it('refuses everything the sample does not show, with the same answer as for what does not exist', async () => {
    const own = await image('own');
    const foreign = await image('foreign');
    const id = await published(femur.id, [paragraph, picture(own)]);
    const elsewhere = await published(other.id, [picture(foreign)], 'Pelvis');
    await mark(id);
    const missing = new ObjectId().toHexString();
    for (const url of [
      imageUrl(foreign),
      imageUrl(missing),
      imageUrl('not-an-id'),
      fileUrl(other.id, other.viewer),
      fileUrl(femur.id, other.viewer),
      // The original of a converted model is not what the viewer loads.
      fileUrl(femur.id, femur.original),
      fileUrl(femur.id, missing),
      fileUrl(missing, femur.viewer),
    ])
      expect((await http().get(url)).status, url).toBe(404);
    // The existing operations stay behind the sign-in, the marked chapter included.
    for (const url of [
      '/api/chapters',
      `/api/chapters/${id}`,
      `/api/chapters/${elsewhere}`,
      `/api/chapters/${id}/public-sample`,
      `/api/chapters/images/${own}`,
      `/api/models/${femur.id}`,
      `/api/models/${femur.id}/files/${femur.viewer}`,
    ])
      expect((await http().get(url)).status, url).toBe(401);
    expect((await http().put(`/api/chapters/${id}/public-sample`).send({})).status).toBe(401);
    expect((await http().delete(`/api/chapters/${id}/public-sample`)).status).toBe(401);
  });

  it('only an administrator marks, over the published version she saw and with the rights confirmed', async () => {
    const id = await published(femur.id);
    for (const who of [alice, bart]) {
      expect((await mark(id, { version: 2, rightsConfirmed: true }, who)).status).toBe(403);
      expect(
        (
          await http()
            .delete(`/api/chapters/${id}/public-sample`)
            .set(await who())
        ).status,
      ).toBe(403);
    }
    expect((await mark(id, { version: 2 })).status).toBe(400);
    expect((await mark(id, { version: 2, rightsConfirmed: false })).status).toBe(400);
    expect((await mark(id, { version: 1, rightsConfirmed: true })).status).toBe(409);
    const draftId = await chapter(femur.id);
    expect((await mark(draftId, { version: 1, rightsConfirmed: true })).status).toBe(422);
    expect(await available()).toBe(false);
    const read = await http()
      .get(`/api/chapters/${id}/public-sample`)
      .set(await alice());
    expect(read.body).toEqual({ sample: false, current: null });
    expect(
      (
        await http()
          .get(`/api/chapters/${id}/public-sample`)
          .set(await bart())
      ).status,
    ).toBe(403);
  });

  it('there is one sample: marking another takes the first one back', async () => {
    const pictureId = await image('first');
    const first = await published(femur.id, [picture(pictureId)]);
    const second = await published(other.id, undefined, 'Pelvis');
    await mark(first);
    await mark(second);
    expect((await http().get('/api/public-sample')).body.name).toBe('Pelvis');
    expect((await http().get(imageUrl(pictureId))).status).toBe(404);
    expect((await http().get(fileUrl(femur.id, femur.viewer))).status).toBe(404);
    const read = await http()
      .get(`/api/chapters/${first}/public-sample`)
      .set(await carol());
    expect(read.body).toEqual({ sample: false, current: { chapterId: second, name: 'Pelvis' } });
  });

  it.each([
    [
      'unmarked',
      async (id: string) =>
        expect(
          (
            await http()
              .delete(`/api/chapters/${id}/public-sample`)
              .set(await carol())
          ).status,
        ).toBe(204),
    ],
    [
      'unpublished, and stays private when published again',
      async (id: string) => {
        const res = await http()
          .post(`/api/chapters/${id}/unpublish`)
          .set(await alice())
          .send({ version: 2 });
        expect(res.status).toBe(200);
        expect((await publish(id, 3)).status).toBe(200);
      },
    ],
    [
      'deleted',
      async (id: string) =>
        expect(
          (
            await http()
              .delete(`/api/chapters/${id}?version=2`)
              .set(await alice())
          ).status,
        ).toBe(204),
    ],
  ])('ends at once when the chapter is %s', async (_, end) => {
    const pictureId = await image('png-bytes');
    const id = await published(femur.id, [picture(pictureId)]);
    await mark(id);
    expect(await available()).toBe(true);
    await end(id);
    await expectNothingPublic(femur, pictureId);
    expect(await t.db.collection(PUBLIC_SAMPLE_COLLECTION).countDocuments()).toBe(0);
  });

  it('a marked chapter that is not published shows nothing, whatever the mark says', async () => {
    const pictureId = await image('png-bytes');
    const id = await published(femur.id, [paragraph, picture(pictureId)]);
    await mark(id);
    // Straight in the store: no operation that would also remove the mark.
    await t.db.collection(CHAPTERS_COLLECTION).updateOne({ _id: id as never }, { $set: { state: 'draft' } });
    await expectNothingPublic(femur, pictureId);
    expect(await t.db.collection(PUBLIC_SAMPLE_COLLECTION).countDocuments()).toBe(1);
  });

  it('a model or a picture that leaves the chapter, and a model that is not published, are public no more', async () => {
    const pictureId = await image('png-bytes');
    const id = await published(femur.id, [paragraph, picture(pictureId)]);
    await mark(id);
    const saved = await http()
      .put(`/api/chapters/${id}`)
      .set(await alice())
      .send({
        name: 'Femur',
        description: null,
        content: { blocks: [paragraph] },
        mainModelId: other.id,
        subchapterModels: [],
        version: 2,
      });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await http().get(fileUrl(femur.id, femur.viewer))).status).toBe(404);
    expect((await http().get(imageUrl(pictureId))).status).toBe(404);
    expect((await http().get(fileUrl(other.id, other.viewer))).status).toBe(200);

    await t.db.collection(MODELS_COLLECTION).updateOne({ _id: new ObjectId(other.id) }, { $set: { state: 'draft' } });
    expect((await http().get(fileUrl(other.id, other.viewer))).status).toBe(404);
    expect((await http().get('/api/public-sample')).body.models).toEqual([]);
  });
});
