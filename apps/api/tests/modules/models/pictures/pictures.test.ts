import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { ObjectId, type GridFSFile, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  KIT_MONGO,
  CleanupRegistry,
  JOBS_COLLECTION,
  loadMatrix,
  ServiceKitModule,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { ModelsModule } from '../../../../src/modules/models';
import {
  MODELS_OPTIONS,
  modelsOptionsSchema,
  OwnerDirectory,
  VIRUS_SCANNER,
} from '../../../../src/modules/models/options';
import { PICTURE_CLEANUP, pictureCleanupTask } from '../../../../src/modules/models/pictures/cleanup';
import type { ModelPictureDocument } from '../../../../src/modules/models/pictures/picture';
import { ModelProcessor } from '../../../../src/modules/models/model-processor';
import { ModelsService } from '../../../../src/modules/models/models.service';
import { PicturesService } from '../../../../src/modules/models/pictures/pictures.service';
import { OperationsModule } from '../../../../src/modules/operations';
import { makeJpeg, makePng, makeWebp, pngChunk } from '../../chapters/images/images.fixture';
import {
  holdCall,
  holdWrite,
  openMultipart,
  over,
  PART_END,
  partHead,
  watchUpload,
} from '../../../shared/lost-connection';
import { loseCommitAnswer } from '../../../lost-commit';

// The pictures of models (#674) over HTTP on a real Mongo: the upload's checks (FILE-032), the save with a model and
// what a change of files does with picture and view (MOD-041), who reads them (FILE-033) and the cleanup (FILE-034).

vi.setConfig({ testTimeout: 30_000 });

class FakeScanner implements VirusScanner {
  mode: 'clean' | 'infected' | 'unavailable' = 'clean';
  async scan(content: Readable | Buffer): Promise<ScanVerdict> {
    if (!Buffer.isBuffer(content)) for await (const _ of content); // read it all, like clamd
    if (this.mode === 'infected') return { verdict: 'infected', signature: 'Eicar-Test-Signature' };
    if (this.mode === 'unavailable') return { verdict: 'error', reason: 'unavailable', detail: 'connect ECONNREFUSED' };
    return { verdict: 'clean' };
  }
}
class FakeOwners extends OwnerDirectory {
  override async isTeacher(): Promise<boolean> {
    return true;
  }
}

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const scanner = new FakeScanner();
const repoRoot = path.resolve(__dirname, '../../../../../..');

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: withDatabase(inject('mongoUrl'), t.db.databaseName) });
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({
          MONGO_URL: t.url,
          QUEUE_POLL_MS: '20',
          OUTBOX_POLL_MS: '20',
          QUEUE_MAX_CONCURRENCY: '8',
          CLEANUP_INTERVAL_S: '86400',
        }),
        matrix: loadMatrix(),
        logger: captureLogger().logger,
        keys: issuer.keys,
      }),
      OperationsModule,
      ModelsModule,
    ],
  })
    .overrideProvider(MODELS_OPTIONS)
    .useValue(modelsOptionsSchema.parse({}))
    .overrideProvider(VIRUS_SCANNER)
    .useValue(scanner)
    .overrideProvider(OwnerDirectory)
    .useValue(new FakeOwners())
    .compile();
  app = configureApp(ref.createNestApplication({ logger: false }));
  await app.listen(0, '127.0.0.1');
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  scanner.mode = 'clean';
  for (const c of [
    'models_models',
    'models_uploads',
    'models_pictures',
    'models_pictures.files',
    'models_pictures.chunks',
    'models_picture_uploaders',
    'kit_idempotency',
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[] = ['teacher']) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
const ALICE = () => auth('alice-sub');
const DANA = () => auth('dana-sub');
const BART = () => auth('bart-sub', ['student']);
const CAROL = () => auth('carol-sub', ['admin']);
let keyN = 0;
const key = () => `picture-key-${++keyN}-abcdef`;

const pictures = () => t.db.collection<ModelPictureDocument>('models_pictures');
const pictureFiles = () => t.db.collection<GridFSFile>('models_pictures.files');
const models = () => t.db.collection('models_models');
const operation = (id: string) => t.db.collection<{ _id: string; state: string }>('operations').findOne({ _id: id });

const PNG = makePng(780, 540);
const VIEW = { position: [1, 2, 3], target: [0, 0.5, -1] };
const OTHER_VIEW = { position: [4, 5, 6], target: [0, 0, 0] };

async function postPicture(content: Buffer, headers?: Record<string, string>, fileName = 'picture.png') {
  return http()
    .post('/api/models/pictures')
    .set(headers ?? (await ALICE()))
    .attach('file', content, fileName);
}
async function picture(headers?: Record<string, string>): Promise<string> {
  const res = await postPicture(PNG, headers);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.pictureId as string;
}

async function settle(operationId: string): Promise<string> {
  await expect
    .poll(async () => (await operation(operationId))?.state, { timeout: ciMs(10_000) })
    .toMatch(/succeeded|failed/);
  await expect
    .poll(
      async () =>
        (await t.db.collection<{ _id: string; state: string }>(JOBS_COLLECTION).findOne({ _id: operationId }))?.state,
    )
    .not.toBe('running');
  return (await operation(operationId))!.state;
}

function glb(seed = 0): Buffer {
  const b = Buffer.alloc(64 + seed * 4);
  b.write('glTF', 0, 'latin1');
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(b.length, 8);
  return b;
}

async function file(name: string, content: Buffer, headers?: Record<string, string>): Promise<string> {
  const res = await http()
    .post('/api/models/uploads')
    .set(headers ?? (await ALICE()))
    .set('Idempotency-Key', key())
    .attach('file', content, name);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  expect(await settle(res.body.id)).toBe('succeeded');
  return res.body.resource.id as string;
}
const modelFile = (seed = 0) => file('organ.glb', glb(seed));
const textureFile = () => file('main.jpg', makeJpeg());
const areasFile = (content = '#AABBCC;Lalok\n') => file('detail.csv', Buffer.from(content));

interface Tree {
  model: string;
  main?: string | undefined;
  detail?: string | undefined;
  csv?: string | undefined;
}
const tree = ({ model, main, detail, csv }: Tree) => ({
  uploadId: model,
  fileSenseType: 'MODEL',
  relatedFiles: [
    ...(main ? [{ uploadId: main, fileSenseType: 'MAIN_TEXTURE' }] : []),
    ...(detail
      ? [
          {
            uploadId: detail,
            fileSenseType: 'OTHER_TEXTURE',
            relatedFiles: csv ? [{ uploadId: csv, fileSenseType: 'CSV_FILE' }] : [],
          },
        ]
      : []),
  ],
});

async function post(body: Record<string, unknown>, headers?: Record<string, string>) {
  return http()
    .post('/api/models')
    .set(headers ?? (await ALICE()))
    .set('Idempotency-Key', key())
    .send({ name: 'Lebka', ...body });
}
/** What a picture drawn now from the model's files names (`picture.source`). */
async function source(id: string) {
  const d = (await doc(id))!;
  const files = d['files'] as { id: string } | null;
  const main = d['mainTexture'] as { textureFileId: string } | null;
  return { modelFileId: files?.id ?? 'none', mainTextureFileId: main?.textureFileId ?? null };
}
/** A save over the current version; a picture alone names the current files, as the form does. */
async function put(id: string, body: Record<string, unknown>, headers?: Record<string, string>) {
  const version = (await doc(id))!['version'] as number;
  const sent = body['picture'] as { source?: unknown } | undefined;
  if (sent && !body['files'] && !sent.source) body = { ...body, picture: { ...sent, source: await source(id) } };
  return http()
    .put(`/api/models/${id}`)
    .set(headers ?? (await ALICE()))
    .set('Idempotency-Key', key())
    .send({ name: 'Lebka', version, ...body });
}
/** A save that succeeds, its processing included. */
async function save(id: string, body: Record<string, unknown>) {
  const res = await put(id, body);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  expect(await settle(res.body.id)).toBe('succeeded');
}
const doc = (id: string) => models().findOne({ _id: new ObjectId(id) });
const read = async (id: string, headers?: Record<string, string>) =>
  http()
    .get(`/api/models/${id}`)
    .set(headers ?? (await ALICE()));
const download = async (id: string, pictureId: string, headers?: Record<string, string>) =>
  http()
    .get(`/api/models/${id}/pictures/${pictureId}`)
    .set(headers ?? (await ALICE()))
    .buffer(true)
    .parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });

/** A ready model of alice with a main texture, an areas texture and, unless told otherwise, a picture with VIEW. */
async function model(options: { picture?: boolean; view?: typeof VIEW | null } = {}) {
  const files = {
    model: await modelFile(),
    main: await textureFile(),
    detail: await textureFile(),
    csv: await areasFile(),
  };
  const pictureId = options.picture === false ? undefined : await picture();
  const view = options.view === undefined ? VIEW : options.view;
  const res = await post({ files: tree(files), ...(pictureId ? { picture: { pictureId, view } } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  expect(await settle(res.body.id)).toBe('succeeded');
  return { id: res.body.resource.id as string, files, pictureId: pictureId! };
}
const state = async (id: string) => {
  const d = (await doc(id))!;
  return { pictureId: (d['picture'] as { id: string } | null)?.id ?? null, view: d['pictureView'] as unknown };
};

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const f of ['common.yaml', 'model.yaml'])
  ajv.addSchema({
    $id: `https://mish.test/api/${f}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', f), 'utf8')),
  });
const expectShape = (name: string, body: unknown) => {
  const validate = ajv.getSchema(`https://mish.test/api/model.yaml#/components/schemas/${name}`)!;
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
};

const nothingStored = async () => {
  expect(await pictures().countDocuments()).toBe(0);
  expect(await pictureFiles().countDocuments()).toBe(0);
};

describe('uploadModelPicture (FILE-032)', () => {
  it.each([
    ['PNG', PNG, 'image/png'],
    ['WebP', makeWebp(780, 540), 'image/webp'],
  ])('201 for a %s of 780 × 540, also from an admin: stored unused', async (_, content, type) => {
    const res = await postPicture(content, await CAROL(), 'anything.bin');
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expectShape('ModelPictureRef', res.body);
    expect(await pictures().findOne({ _id: res.body.pictureId })).toMatchObject({
      contentType: type,
      uploaderId: 'carol-sub',
      modelId: null,
    });
  });

  it('stores the file without its metadata, the pixels as they were', async () => {
    const res = await postPicture(makePng(780, 540, { text: 'GPS-50.0755N', trailer: Buffer.from('payload') }));
    expect(res.status).toBe(201);
    const stored = (await pictures().findOne({ _id: res.body.pictureId }))!;
    expect(stored.bytes).toBe(PNG.length);
    expect(await pictureFiles().countDocuments({ length: PNG.length })).toBe(1);
  });

  const vp8x = (width: number, height: number, flags = 0) => {
    const webp = Buffer.from(makeWebp(width, height));
    webp[20] = flags;
    return webp;
  };
  /** A canvas of 780 × 540 around a frame of another size. */
  const otherFrame = () => {
    const webp = Buffer.from(makeWebp(4000, 4000));
    webp.writeUIntLE(779, 24, 3);
    webp.writeUIntLE(539, 27, 3);
    return webp;
  };
  const rotated = Buffer.from([0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);

  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'latin1');
    head.writeUInt32LE(data.length, 4);
    return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
  };
  const riff = (body: Buffer) => {
    const head = Buffer.from('RIFF\0\0\0\0WEBP', 'latin1');
    head.writeUInt32LE(4 + body.length, 4);
    return Buffer.concat([head, body]);
  };
  const withoutIdat = () => {
    const noIdat = makePng(780, 540);
    const at = noIdat.indexOf('IDAT', 0, 'latin1') - 4;
    return Buffer.concat([noIdat.subarray(0, at), noIdat.subarray(at + 12 + noIdat.readUInt32BE(at))]);
  };

  it.each([
    ['a JPEG', makeJpeg(780, 540)],
    ['a GIF', Buffer.from('GIF89a\x0c\x03\x1c\x02\x00\x00\x00;', 'latin1')],
    ['an SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="780" height="540"/>')],
    ['a PNG one pixel wider', makePng(781, 540)],
    ['a PNG turned', makePng(540, 780)],
    ['a WebP of another size', makeWebp(780, 541)],
    ['an animated PNG', makePng(780, 540, { extra: [pngChunk('acTL', Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]))] })],
    ['a PNG that rotates', makePng(780, 540, { exif: rotated })],
    ['a PNG cut short', PNG.subarray(0, 60)],
    ['a WebP flagged as animated', vp8x(780, 540, 0x02)],
    ['a WebP whose frame is not the canvas', otherFrame()],
    ['a WebP cut short', makeWebp(780, 540).subarray(0, 30)],
    ['a WebP of a canvas only', riff(makeWebp(780, 540).subarray(12, 30))],
    ['a PNG without IDAT', withoutIdat()],
    [
      'a WebP with an animation frame, not flagged',
      riff(Buffer.concat([makeWebp(780, 540).subarray(12), chunk('ANMF', Buffer.alloc(16))])),
    ],
  ])('%s is 422 IMAGE_INVALID and nothing is stored', async (_, content) => {
    const res = await postPicture(content);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.code).toBe('IMAGE_INVALID');
    await nothingStored();
  });

  it('1 000 000 bytes pass, one more is 413 FILE_TOO_LARGE', async () => {
    const sized = (bytes: number) => Buffer.concat([PNG, Buffer.alloc(bytes - PNG.length)]);
    expect((await postPicture(sized(1_000_000))).status).toBe(201);
    const res = await postPicture(sized(1_000_001));
    expect(res.status, JSON.stringify(res.body)).toBe(413);
    expect(res.body.code).toBe('FILE_TOO_LARGE');
    expect(await pictures().countDocuments()).toBe(1);
  });

  it('a commit whose answer is lost keeps the bytes of the record', async () => {
    const commit = loseCommitAnswer(
      app.get<MongoClient>(KIT_MONGO),
      async () => (await pictures().countDocuments()) > 0,
    );
    try {
      expect((await postPicture(PNG)).status).toBe(503);
      expect(commit.lost()).toBe(true);
    } finally {
      commit.restore();
    }
    expect(await pictures().countDocuments()).toBe(1);
    expect(await pictureFiles().countDocuments()).toBe(1);
  });

  it('malware is 422 MALWARE_DETECTED, clamd down 503 with Retry-After; neither stores anything', async () => {
    scanner.mode = 'infected';
    expect((await postPicture(PNG)).body).toMatchObject({ status: 422, code: 'MALWARE_DETECTED' });
    scanner.mode = 'unavailable';
    const down = await postPicture(PNG);
    expect(down.body).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
    expect(down.headers['retry-after']).toBeDefined();
    await nothingStored();
  });

  it('the connection closes after the part ended and before the picture is recorded: nothing is kept', async () => {
    const server = watchUpload(app.get(PicturesService), 'upload');
    const hold = holdWrite('models_pictures.files');
    const client = openMultipart(app, '/api/models/pictures', await ALICE(), 900_000);
    // The part ends at its boundary; the rest of the declared body never comes.
    client.write(Buffer.concat([partHead('p.png'), PNG, PART_END.subarray(0, PART_END.length - 4)]));
    await hold.held;
    client.destroy();
    await over(server.request()!);
    hold.release();
    await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
    await nothingStored();
  });

  it('a student is 403, a body that is not multipart 400', async () => {
    expect((await postPicture(PNG, await BART())).status).toBe(403);
    const json = await http()
      .post('/api/models/pictures')
      .set(await ALICE())
      .send({});
    expect(json.body).toMatchObject({ status: 400, code: 'REQUEST_INVALID' });
    await nothingStored();
  });

  it('50 unused pictures are the quota, also for uploads that run at once (FILE-034)', async () => {
    const ids = await Promise.all(Array.from({ length: 48 }, () => picture()));
    const results = await Promise.all(Array.from({ length: 6 }, () => postPicture(PNG)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    for (const r of results.filter((r) => r.status !== 201))
      expect(r.body).toMatchObject({ status: 422, code: 'IMAGE_QUOTA_EXCEEDED', params: { maxImages: 50 } });
    expect(await pictures().countDocuments()).toBe(50);
    expect(await pictureFiles().countDocuments()).toBe(50);
    // Another uploader has a quota of their own, and a picture saved with a model frees a place.
    await picture(await DANA());
    await pictures().updateOne({ _id: ids[0]! }, { $set: { modelId: new ObjectId().toHexString() } });
    expect((await postPicture(PNG)).status).toBe(201);
  });
});

describe('createModel with a picture (MOD-041)', () => {
  it('the model gets it when its files are processed, and it downloads with its cache headers', async () => {
    const files = { model: await modelFile() };
    const pictureId = await picture();
    const res = await post({ files: tree(files), picture: { pictureId, view: null } });
    expect(res.status).toBe(202);
    expect(await settle(res.body.id)).toBe('succeeded');
    const id = res.body.resource.id as string;
    const view = await read(id);
    expect(view.body).toMatchObject({ pictureId, pictureView: null });
    expectShape('Model', view.body);
    const got = await download(id, pictureId);
    expect(got.status).toBe(200);
    expect(got.body).toEqual(PNG);
    expect(got.headers).toMatchObject({
      'content-type': 'image/png',
      'content-length': String(PNG.length),
      'content-disposition': 'inline',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
      etag: `"${(await pictures().findOne({ _id: pictureId }))!.sha256}"`,
    });
  });

  it('without a picture the model has none', async () => {
    const { id } = await model({ picture: false });
    expect((await read(id)).body).toMatchObject({ pictureId: null, pictureView: null });
  });

  it("an unknown picture, another user's and one already used are 422 UPLOAD_UNKNOWN; nothing is created", async () => {
    const used = (await model()).pictureId;
    const danas = await picture(await DANA());
    const files = { model: await modelFile() };
    for (const pictureId of [used, danas, new ObjectId().toHexString()]) {
      const res = await post({ files: tree(files), picture: { pictureId, view: null } });
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.errors).toEqual([{ pointer: '/picture/pictureId', code: 'UPLOAD_UNKNOWN' }]);
    }
    expect(await models().countDocuments()).toBe(1);
    expect((await pictures().findOne({ _id: danas }))!.modelId).toBeNull();
    // The refused save reserved no file either.
    expect((await post({ files: tree(files) })).status).toBe(202);
  });

  it('a view that is not two points is 400', async () => {
    const files = { model: await modelFile() };
    const pictureId = await picture();
    for (const view of [{ position: [1, 2], target: [0, 0, 0] }, { position: [1, 2, 3] }, 'front', undefined]) {
      const res = await post({ files: tree(files), picture: { pictureId, view } });
      expect(res.status, JSON.stringify(res.body)).toBe(400);
    }
  });

  it('one picture sent by two saves at once: exactly one gets it', async () => {
    const [a, b] = [await model({ picture: false }), await model({ picture: false })];
    const pictureId = await picture();
    const results = await Promise.all([a, b].map((m) => put(m.id, { picture: { pictureId, view: null } })));
    expect(results.map((r) => r.status).sort()).toEqual([202, 422]);
    const holders = [(await state(a.id)).pictureId, (await state(b.id)).pictureId].filter((p) => p !== null);
    expect(holders).toEqual([pictureId]);
  });

  it('a processing that fails removes the new model and leaves the picture unused', async () => {
    const files = {
      model: await modelFile(),
      detail: await textureFile(),
      csv: await areasFile('#ff0000;Head\ninvalid-row\n'),
    };
    const pictureId = await picture();
    const res = await post({ files: tree(files), picture: { pictureId, view: null } });
    expect(await settle(res.body.id)).toBe('failed');
    expect(await models().countDocuments()).toBe(0);
    expect((await pictures().findOne({ _id: pictureId }))!.modelId).toBeNull();
  });
});

describe('updateModel without files (MOD-041)', () => {
  it('a new view replaces the picture and removes the old one', async () => {
    const { id, pictureId } = await model();
    const next = await picture();
    const version = (await doc(id))!['version'] as number;
    await save(id, { picture: { pictureId: next, view: OTHER_VIEW } });
    expect(await state(id)).toEqual({ pictureId: next, view: OTHER_VIEW });
    expect((await doc(id))!['version']).toBe(version + 1);
    expect((await download(id, pictureId)).status).toBe(404);
    expect((await download(id, next)).status).toBe(200);
    expect(await pictures().countDocuments()).toBe(1);
    expect(await pictureFiles().countDocuments()).toBe(1);
  });

  it('name and orientation change neither picture nor view', async () => {
    const { id, pictureId } = await model();
    await save(id, { name: 'Jiná', orientation: { front: '+x', up: '+z' } });
    expect(await state(id)).toEqual({ pictureId, view: VIEW });
  });

  it('two saves at once: one wins, the picture of the other stays unused', async () => {
    const { id } = await model();
    const [first, second] = [await picture(), await picture()];
    const version = (await doc(id))!['version'] as number;
    const headers = await ALICE();
    const from = await source(id);
    const results = await Promise.all(
      [first, second].map((pictureId) =>
        http()
          .put(`/api/models/${id}`)
          .set(headers)
          .set('Idempotency-Key', key())
          .send({ name: 'Lebka', version, picture: { pictureId, view: null, source: from } }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
    const won = results[0]!.status === 202 ? first : second;
    const lost = won === first ? second : first;
    expect((await state(id)).pictureId).toBe(won);
    expect((await pictures().findOne({ _id: lost }))!.modelId).toBeNull();
  });

  it('an admin saves only a picture of their own', async () => {
    const { id, pictureId } = await model();
    const alices = await picture();
    const refused = await put(id, { picture: { pictureId: alices, view: null } }, await CAROL());
    expect(refused.body).toMatchObject({ status: 422, errors: [{ code: 'UPLOAD_UNKNOWN' }] });
    expect((await state(id)).pictureId).toBe(pictureId);
    const own = await picture(await CAROL());
    expect((await put(id, { picture: { pictureId: own, view: null } }, await CAROL())).status).toBe(202);
    expect((await state(id)).pictureId).toBe(own);
  });

  it('a model deleted after the guard read it: 404, the picture stays unused', async () => {
    const { id } = await model();
    const next = await picture();
    const service = app.get(ModelsService);
    const real = service.get.bind(service);
    vi.spyOn(service, 'get').mockImplementationOnce(async (modelId) => {
      const found = await real(modelId);
      await models().deleteOne({ _id: new ObjectId(modelId) });
      return found;
    });
    const res = await http()
      .put(`/api/models/${id}`)
      .set(await ALICE())
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', version: 2, picture: { pictureId: next, view: null, source: await source(id) } });
    expect(res.status, JSON.stringify(res.body)).toBe(404);
    expect((await pictures().findOne({ _id: next }))!.modelId).toBeNull();
  });
});

describe('what a picture was drawn from (MOD-041)', () => {
  /** A save of the picture alone as a tab sends it: the version and the files it has read. */
  const saveDrawn = async (id: string, version: number, from: unknown, pictureId: string) =>
    http()
      .put(`/api/models/${id}`)
      .set(await ALICE())
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', version, picture: { pictureId, view: null, ...(from ? { source: from } : {}) } });
  const versionOf = async (id: string) => (await doc(id))!['version'] as number;

  it.each([
    ['model file', async () => ({ model: await modelFile(1) })],
    ['main texture', async () => ({ main: await textureFile() })],
    ['main texture, now none,', async () => ({ main: undefined })],
  ])('a tab that read before the %s was switched saves no picture: 409', async (_, change) => {
    const { id, files } = await model();
    const gate = holdCall(app.get(ModelProcessor) as never, 'process');
    const res = await put(id, { files: tree({ ...files, ...(await change()) }) });
    // The second tab reads the model while its old files are still served, and draws them.
    const version = await versionOf(id);
    const drawn = await source(id);
    const late = await picture();
    gate.release();
    expect(await settle(res.body.id)).toBe('succeeded');
    expect(await versionOf(id)).toBe(version);
    const refused = await saveDrawn(id, version, drawn, late);
    expect(refused.body).toMatchObject({ status: 409, code: 'VERSION_CONFLICT', params: { currentVersion: version } });
    expect((await pictures().findOne({ _id: late }))!.modelId).toBeNull();
    expect((await saveDrawn(id, version, await source(id), late)).status).toBe(202);
  });

  it('without naming it a picture alone is 422 and stays unused', async () => {
    const { id, pictureId } = await model();
    const next = await picture();
    const res = await saveDrawn(id, await versionOf(id), undefined, next);
    expect(res.body).toMatchObject({
      status: 422,
      code: 'VALIDATION_FAILED',
      errors: [{ pointer: '/picture/source', code: 'REQUIRED' }],
    });
    expect((await state(id)).pictureId).toBe(pictureId);
    expect((await pictures().findOne({ _id: next }))!.modelId).toBeNull();
  });

  it('with files: a tab older than the save of another one is 409, also after that processing failed', async () => {
    const { id, files, pictureId } = await model();
    const version = await versionOf(id);
    const bad = await areasFile('#ff0000;Head\ninvalid-row\n');
    const failed = await put(id, { files: tree({ ...files, model: await modelFile(1), csv: bad }) });
    expect(await settle(failed.body.id)).toBe('failed');
    const next = await picture();
    const res = await http()
      .put(`/api/models/${id}`)
      .set(await ALICE())
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', version, files: tree(files), picture: { pictureId: next, view: null } });
    expect(res.body).toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    expect((await state(id)).pictureId).toBe(pictureId);
    expect((await pictures().findOne({ _id: next }))!.modelId).toBeNull();
  });
});

describe('updateModel with files (MOD-041)', () => {
  it('a new model file drops picture and view, also for a client that sends none', async () => {
    const { id, files, pictureId } = await model();
    await save(id, { files: tree({ ...files, model: await modelFile(1) }) });
    expect(await state(id)).toEqual({ pictureId: null, view: null });
    expect((await download(id, pictureId)).status).toBe(404);
    expect(await pictures().countDocuments()).toBe(0);
    expect(await pictureFiles().countDocuments()).toBe(0);
  });

  it('a new model file takes the picture saved with it', async () => {
    const { id, files } = await model();
    const next = await picture();
    await save(id, { files: tree({ ...files, model: await modelFile(1) }), picture: { pictureId: next, view: null } });
    expect(await state(id)).toEqual({ pictureId: next, view: null });
    expect(await pictures().countDocuments()).toBe(1);
  });

  it.each([
    ['replaced', async () => await textureFile()],
    ['removed', async () => undefined],
  ])('a main texture %s drops the picture and keeps the view', async (_, main) => {
    const { id, files } = await model();
    await save(id, { files: tree({ ...files, main: await main() }) });
    expect(await state(id)).toEqual({ pictureId: null, view: VIEW });
    expect(await pictures().countDocuments()).toBe(0);
  });

  it('a new main texture takes the picture saved with it', async () => {
    const { id, files } = await model();
    const next = await picture();
    await save(id, { files: tree({ ...files, main: await textureFile() }), picture: { pictureId: next, view: VIEW } });
    expect(await state(id)).toEqual({ pictureId: next, view: VIEW });
  });

  it('other textures and CSV files change nothing', async () => {
    const { id, files, pictureId } = await model();
    await save(id, { files: tree({ ...files, csv: await areasFile('#112233;Krk\n') }) });
    await save(id, { files: tree({ model: files.model, main: files.main, detail: await textureFile() }) });
    expect(await state(id)).toEqual({ pictureId, view: VIEW });
  });

  it('a failed processing keeps the old picture; the new one is unused again and can be saved later', async () => {
    const { id, files, pictureId } = await model();
    const next = await picture();
    const bad = await areasFile('#ff0000;Head\ninvalid-row\n');
    const res = await put(id, {
      files: tree({ ...files, model: await modelFile(1), csv: bad }),
      picture: { pictureId: next, view: null },
    });
    expect(await settle(res.body.id)).toBe('failed');
    expect(await state(id)).toEqual({ pictureId, view: VIEW });
    expect((await pictures().findOne({ _id: next }))!.modelId).toBeNull();
    await save(id, { picture: { pictureId: next, view: null } });
    expect((await state(id)).pictureId).toBe(next);
  });

  it('while files are processed a picture alone is 409; a change of name then does not revive the old picture', async () => {
    const { id, files, pictureId } = await model();
    const gate = holdCall(app.get(ModelProcessor) as never, 'process');
    const res = await put(id, { files: tree({ ...files, model: await modelFile(1) }) });
    expect(res.status).toBe(202);
    const alone = await picture();
    const refused = await put(id, { picture: { pictureId: alone, view: null } });
    expect(refused.body).toMatchObject({ status: 409, code: 'MODEL_PROCESSING' });
    expect((await pictures().findOne({ _id: alone }))!.modelId).toBeNull();
    expect((await put(id, { name: 'Jiná' })).status).toBe(202);
    expect((await state(id)).pictureId).toBe(pictureId);
    gate.release();
    expect(await settle(res.body.id)).toBe('succeeded');
    expect(await state(id)).toEqual({ pictureId: null, view: null });
    expect((await doc(id))!['name']).toBe('Jiná');
  });

  it('a model without files takes no picture alone', async () => {
    const { id } = await model({ picture: false });
    await models().updateOne({ _id: new ObjectId(id) }, { $set: { files: null, pending: null } });
    const res = await put(id, { picture: { pictureId: await picture(), view: null } });
    expect(res.body).toMatchObject({ status: 409, code: 'MODEL_PROCESSING' });
  });
});

describe('who reads the picture (FILE-033, D7)', () => {
  it('a draft: a student gets 404 everywhere and never its id', async () => {
    const { id, pictureId } = await model();
    const bart = await BART();
    expect((await download(id, pictureId, bart)).status).toBe(404);
    expect((await download(id, new ObjectId().toHexString(), bart)).status).toBe(404);
    expect((await read(id, bart)).status).toBe(404);
    expect((await http().get(`/api/models/${id}/summary`).set(bart)).status).toBe(404);
    for (const url of ['/api/models', `/api/models/batch?ids=${id}`]) {
      const res = await http().get(url).set(bart);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body)).not.toContain(pictureId);
    }
  });

  it('pictureId for every reader, pictureView only for who may edit', async () => {
    const { id, pictureId } = await model();
    expect((await read(id)).body).toMatchObject({ pictureId, pictureView: VIEW });
    expect((await read(id, await CAROL())).body.pictureView).toEqual(VIEW);
    const other = await read(id, await DANA());
    expect(other.body.pictureId).toBe(pictureId);
    expect(other.body).not.toHaveProperty('pictureView');
    await models().updateOne({ _id: new ObjectId(id) }, { $set: { state: 'published' } });
    const bart = await BART();
    for (const url of [`/api/models/${id}`, `/api/models/${id}/summary`]) {
      const res = await http().get(url).set(bart);
      expect(res.body.pictureId).toBe(pictureId);
      expect(res.body).not.toHaveProperty('pictureView');
    }
    const list = await http().get('/api/models').set(bart);
    expect(list.body.elements[0].pictureId).toBe(pictureId);
    expectShape('QuickModelPage', list.body);
    expect((await download(id, pictureId, bart)).status).toBe(200);
  });

  it('the picture of files still being processed is not served', async () => {
    const { id, files } = await model();
    await models().updateOne({ _id: new ObjectId(id) }, { $set: { state: 'published' } });
    const gate = holdCall(app.get(ModelProcessor) as never, 'process');
    const next = await picture();
    const res = await put(id, {
      files: tree({ ...files, model: await modelFile(1) }),
      picture: { pictureId: next, view: null },
    });
    expect((await download(id, next, await BART())).status).toBe(404);
    expect((await download(id, next)).status).toBe(404);
    gate.release();
    expect(await settle(res.body.id)).toBe('succeeded');
    expect((await download(id, next, await BART())).status).toBe(200);
  });

  it('the id of another model, an unused one and a malformed one', async () => {
    const [a, b] = [await model(), await model()];
    expect((await download(a.id, b.pictureId)).status).toBe(404);
    expect((await download(a.id, await picture())).status).toBe(404);
    expect((await download(a.id, 'x.y')).status).toBe(400);
  });
});

describe('deleting and cleaning up (FILE-034)', () => {
  it('a deleted model takes its picture and the one of files still being processed', async () => {
    const { id, files } = await model();
    const gate = holdCall(app.get(ModelProcessor) as never, 'process');
    const pending = await put(id, {
      files: tree({ ...files, model: await modelFile(1) }),
      picture: { pictureId: await picture(), view: null },
    });
    const version = (await doc(id))!['version'] as number;
    const res = await http()
      .delete(`/api/models/${id}?version=${version}`)
      .set(await ALICE());
    expect(res.status).toBe(204);
    expect(await pictures().countDocuments()).toBe(0);
    expect(await pictureFiles().countDocuments()).toBe(0);
    gate.release();
    expect(await settle(pending.body.id)).toBe('failed');
  });

  const cleanup = (db: unknown, hours: number) =>
    pictureCleanupTask(() => new Date(Date.now() + hours * 3600_000)).run({
      db,
      signal: new AbortController().signal,
    } as never);

  it('is one of the registered cleanup tasks', () => {
    expect(app.get(CleanupRegistry).names).toContain(PICTURE_CLEANUP);
  });

  it('leaves a picture that a save takes after the cleanup listed it', async () => {
    const id = await picture();
    // A save takes it between the listing and the delete.
    const db = {
      collection: (name: string) => {
        const real = t.db.collection(name);
        if (name !== 'models_pictures') return real;
        return {
          find: real.find.bind(real),
          countDocuments: real.countDocuments.bind(real),
          deleteOne: async (filter: Record<string, unknown>) => {
            await pictures().updateOne({ _id: id }, { $set: { modelId: 'taken' } });
            return real.deleteOne(filter);
          },
        };
      },
    };
    expect(await cleanup(db, 25)).toBe(0);
    expect(await pictures().countDocuments()).toBe(1);
    expect(await pictureFiles().countDocuments()).toBe(1);
  });

  it('removes old chunks that have no file', async () => {
    const chunks = t.db.collection('models_pictures.chunks');
    const chunk = (files_id: ObjectId) => ({ files_id, n: 0, data: Buffer.from('x') });
    const old = ObjectId.createFromTime(Math.floor(Date.now() / 1000) - 7200);
    const fresh = new ObjectId();
    await chunks.insertMany([chunk(old), chunk(fresh)]);
    expect(await cleanup(t.db, 0)).toBe(1);
    expect((await chunks.find().toArray()).map((c) => c['files_id'])).toEqual([fresh]);
  });

  it('removes unused pictures after 24 h and files without a record; a model keeps its picture', async () => {
    const { pictureId } = await model();
    const unused = await picture();
    const orphan = await picture();
    await pictures().deleteOne({ _id: orphan });
    const run = async (hours: number) =>
      pictureCleanupTask(() => new Date(Date.now() + hours * 3600_000)).run({
        db: t.db,
        signal: new AbortController().signal,
      } as never);
    expect(await run(0)).toBe(0);
    expect(await run(2)).toBe(1);
    expect(await pictureFiles().countDocuments()).toBe(2);
    expect(await run(25)).toBe(1);
    expect((await pictures().find().toArray()).map((p) => p._id)).toEqual([pictureId]);
    expect(await pictureFiles().countDocuments()).toBe(1);
    expect(await pictures().findOne({ _id: unused })).toBeNull();
  });
});
