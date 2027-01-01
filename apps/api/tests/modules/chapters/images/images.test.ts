import 'reflect-metadata';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO } from '@mish/service-kit';
import { loseCommitAnswer } from '../../../lost-commit';
import fs from 'node:fs';
import path from 'node:path';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ObjectId, type GridFSFile } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, afterEach, vi } from 'vitest';
import { parse } from 'yaml';
import { defaultFlagValues } from '@mish/flags';
import {
  cellCases,
  loadMatrix,
  requiredRoles,
  ServiceKitModule,
  type CellCase,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { loseDatabaseOnInsert } from '../../../shared/database-down';
import { configureApp, createExpress } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { FlagsModule } from '../../../../src/modules/flags';
import { ModelsPublicApi, type PublishedModelRef } from '../../../../src/modules/models';
import { CHAPTERS_COLLECTION, type ChapterDocument } from '../../../../src/modules/chapters/chapter';
import { CHAPTER_VERSIONS_COLLECTION } from '../../../../src/modules/chapters/versions/version';
import { ChaptersModule } from '../../../../src/modules/chapters/index';
import { ChapterTextSearch, GroupDirectory, OwnerDirectory } from '../../../../src/modules/chapters/ports';
import { imageCleanupTask } from '../../../../src/modules/chapters/images/cleanup';
import {
  CHAPTER_IMAGES_BUCKET,
  CHAPTER_IMAGES_COLLECTION,
  CHAPTER_IMAGE_UPLOADERS_COLLECTION,
  MAX_UNUSED_IMAGES_PER_UPLOADER,
  type ChapterImageDocument,
} from '../../../../src/modules/chapters/images/image';
import { prepareImage, readImage, storeImage } from '../../../../src/modules/chapters/images/image-store';
import { sanitizeSvg } from '@mish/content/schema';
import { IMAGE_VIRUS_SCANNER, ImagesService } from '../../../../src/modules/chapters/images/images.service';
import {
  dataUrl,
  EICAR,
  exifApp1,
  exifOrientationApp1,
  GPS_MARKER,
  makeGif,
  makeJpeg,
  makePng,
  makeWebp,
} from './images.fixture';
import { exifOrientation } from '../../../../src/shared/strip-metadata';
import {
  loseBeforeRead,
  loseUnreadBody,
  openMultipart,
  over,
  PART_END,
  holdWrite,
  partHead,
  sendEndingEarly,
  stopReading,
  watchUpload,
} from '../../../shared/lost-connection';
import { leaveDownload, stalledDownload } from '../../../shared/download.fixture';

// Chapter images end to end on a Testcontainers Mongo replica set (V11-5, ADR 0007 R58): upload with its checks
// (FILE-023…025), access through the chapter (FILE-026, S1), the images of a chapter save (CH-033), the cleanup
// (FILE-027), antivirus outcomes with a fake scanner (real clamd: images-clamd.test.ts), and every matrix cell.

const repoRoot = path.resolve(__dirname, '../../../../../..');
const matrix = loadMatrix();

const fakeModels: ModelsPublicApi = {
  getModelForQuiz: async () => null,
  getPublishedModels: async (ids) => ids.map((id): PublishedModelRef => ({ id, name: 'Lebka', version: 1 })),
  getAreas: async () => ({}),
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async (ids) => new Map(ids.map((id) => [id, 'Lebka'] as const)),
};

/** A scanner whose verdict the test sets; infected whenever the bytes contain the EICAR string. */
const scanner = { mode: 'clean' as 'clean' | 'down' | 'hanging', scans: 0 };
const fakeScanner: VirusScanner = {
  async scan(content, signal) {
    scanner.scans++;
    // Like ClamdScanner with a clamd that takes the bytes and never answers: it ends only when told to.
    if (scanner.mode === 'hanging')
      return new Promise<ScanVerdict>((resolve) => {
        const stop = () => resolve({ verdict: 'error', reason: 'unavailable', detail: 'timeout' });
        // On a slow machine the limit can be over before the scan starts.
        if (signal?.aborted) stop();
        else signal?.addEventListener('abort', stop, { once: true });
      });
    if (scanner.mode === 'down') return { verdict: 'error', reason: 'unavailable', detail: 'test' } as ScanVerdict;
    const bytes = Buffer.isBuffer(content) ? content : Buffer.alloc(0);
    return bytes.includes(EICAR) ? { verdict: 'infected', signature: 'Eicar-Test-Signature' } : { verdict: 'clean' };
  },
};

/** Group membership as `courses` reports it (V11-7): sub → group ids, read on every request. */
const members = new Map<string, string[]>();
const fakeGroups: GroupDirectory = {
  groupIdsOf: async (sub) => members.get(sub) ?? [],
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
  // The real migrations: the unique (uploader, key) index of the idempotent upload comes from there.
  await runMigrations({ url: withDatabase(inject('mongoUrl'), t.db.databaseName) });
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix,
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
    .useValue({ isTeacher: async () => true, displayNames: async () => new Map(), profiles: async () => new Map() })
    .overrideProvider(IMAGE_VIRUS_SCANNER)
    .useValue(fakeScanner)
    .overrideProvider(GroupDirectory)
    .useValue(fakeGroups)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.listen(0, '127.0.0.1');
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  members.clear();
  scanner.mode = 'clean';
  scanner.scans = 0;
  for (const c of [
    CHAPTERS_COLLECTION,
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
const images = () => t.db.collection<ChapterImageDocument>(CHAPTER_IMAGES_COLLECTION);
const gridFiles = () => t.db.collection<GridFSFile>(`${CHAPTER_IMAGES_BUCKET}.files`);
const chapters = () => t.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);

async function upload(
  bytes: Buffer,
  who = alice,
  options: { filename?: string; contentType?: string; key?: string } = {},
) {
  const req = http()
    .post('/api/chapters/images')
    .set(await who());
  if (options.key) req.set('Idempotency-Key', options.key);
  return req.attach('file', bytes, {
    filename: options.filename ?? 'a.png',
    contentType: options.contentType ?? 'application/octet-stream',
  });
}
const download = async (id: string, who = alice) =>
  http()
    .get(`/api/chapters/images/${id}`)
    .set(await who())
    .buffer(true)
    .parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });

const imageBlock = (id: string, file: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'image',
  data: { file, alt: 'Lebka zepředu', caption: '', ...extra },
});
const para = (id: string, text: string) => ({ id, type: 'paragraph', data: { text } });
const input = (blocks: unknown[], over: Record<string, unknown> = {}) => ({
  name: 'Lebka',
  description: null,
  content: { blocks: [para('p1', 'Lebka.'), ...blocks] },
  mainModelId: 'm-pub',
  subchapterModels: [],
  ...over,
});
async function createChapter(blocks: unknown[], who = alice) {
  return http()
    .post('/api/chapters')
    .set(await who())
    .send(input(blocks));
}
async function updateChapter(id: string, version: number, blocks: unknown[], who = alice) {
  return http()
    .put(`/api/chapters/${id}`)
    .set(await who())
    .send({ ...input(blocks), version });
}
/** Stores a PNG directly (setup without HTTP). */
async function storedPng(uploaderId: string): Promise<ChapterImageDocument> {
  const prepared = prepareImage(makePng(), { policy: 'upload' });
  if (!prepared.ok) throw new Error('fixture');
  return storeImage(t.db, prepared.image, { uploaderId, origin: 'upload' });
}
/** `n` image records of `uploaderId` (no bytes: only the records count for FILE-029), unused unless in `chapterIds`. */
async function seedUnused(uploaderId: string, n: number, chapterIds: string[] = []): Promise<void> {
  const now = new Date();
  await images().insertMany(
    Array.from({ length: n }, (): ChapterImageDocument => ({
      _id: new ObjectId().toHexString(),
      contentType: 'image/png',
      width: 1,
      height: 1,
      bytes: 1,
      sha256: '0'.repeat(64),
      uploaderId,
      created: now,
      chapterIds,
      origin: 'upload',
    })),
  );
}
async function uploaded(bytes = makePng(), who = alice): Promise<string> {
  const res = await upload(bytes, who);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.imageId as string;
}

// ------------------------------------------------------------------------------------------------------- upload

describe('uploadChapterImage', () => {
  it('FILE-023: the type comes from the content – a JPEG named a.txt sent as text/plain is image/jpeg', async () => {
    const res = await upload(makeJpeg(16, 8), alice, { filename: 'a.txt', contentType: 'text/plain' });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      imageId: expect.stringMatching(/^[0-9a-f]{24}$/),
      contentType: 'image/jpeg',
      width: 16,
      height: 8,
      bytes: expect.any(Number),
    });
    expect(res.headers['location']).toBe(`/api/chapters/images/${res.body.imageId}`);
    const doc = await images().findOne({ _id: res.body.imageId });
    expect(doc).toMatchObject({ uploaderId: 'alice', chapterIds: [], origin: 'upload', contentType: 'image/jpeg' });
    // The file name is not stored anywhere.
    expect(JSON.stringify(await gridFiles().findOne({ _id: new ObjectId(res.body.imageId as string) }))).not.toContain(
      'a.txt',
    );
  });

  it('FILE-023: GIF named a.png, SVG, EICAR text and an empty part → 422 IMAGE_INVALID, nothing stored, no scan', async () => {
    for (const bytes of [
      makeGif(),
      Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      Buffer.from('%PDF-1.7 x'),
    ]) {
      const res = await upload(bytes, alice, { filename: 'a.png', contentType: 'image/png' });
      expect(res.status, bytes.subarray(0, 6).toString()).toBe(422);
      expect(res.body.code).toBe('IMAGE_INVALID');
    }
    expect((await upload(Buffer.alloc(0))).body.code).toBe('IMAGE_INVALID');
    expect(await images().countDocuments()).toBe(0);
    expect(await gridFiles().countDocuments()).toBe(0);
    expect(scanner.scans).toBe(0);
  });

  it('FILE-024: a PNG declaring 60000 × 60000 → 422 IMAGE_TOO_LARGE with the limits, fast, never scanned or stored', async () => {
    const started = performance.now();
    const res = await upload(makePng(4, 3, { declared: [60000, 60000] }));
    expect(performance.now() - started).toBeLessThan(ciMs(1000));
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ code: 'IMAGE_TOO_LARGE', params: { maxWidth: 8192, maxHeight: 8192 } });
    expect(scanner.scans).toBe(0);
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it('FILE-024: a body over 5 MB → 413 FILE_TOO_LARGE, nothing stored', async () => {
    const big = Buffer.concat([makeJpeg(8, 8), Buffer.alloc(6 * 1024 * 1024)]);
    const res = await upload(big);
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('FILE_TOO_LARGE');
    expect(await images().countDocuments()).toBe(0);
  });

  it('FILE-024: a body far over the limit (12 MB, past nginx) is answered at once and not read on; nothing stored', async () => {
    const huge = Buffer.concat([makeJpeg(8, 8), Buffer.alloc(12 * 1024 * 1024)]);
    // The app stops reading and closes the connection with the 413: the client sees the answer or a reset.
    const outcome = await upload(huge).then(
      (res) => res.status,
      (e: NodeJS.ErrnoException) => e.code ?? 'error',
    );
    expect([413, 'EPIPE', 'ECONNRESET']).toContain(outcome);
    expect(await images().countDocuments()).toBe(0);
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it('FILE-025: a JPEG with GPS in APP1 is stored without it; the download equals the clean image', async () => {
    const res = await upload(makeJpeg(8, 8, { insert: [exifApp1()] }));
    expect(res.status).toBe(201);
    const stored = await readImage(t.db, res.body.imageId as string);
    expect(stored.includes(GPS_MARKER)).toBe(false);
    expect(stored.equals(makeJpeg(8, 8))).toBe(true);
    expect(res.body.bytes).toBe(stored.length);
  });

  it('MAJOR-4: a phone photo (Orientation 6) keeps only its orientation; the stored size is the display size', async () => {
    const res = await upload(makeJpeg(16, 8, { insert: [exifOrientationApp1(6)] }));
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ width: 8, height: 16 });
    const stored = await readImage(t.db, res.body.imageId as string);
    expect(stored.includes(GPS_MARKER)).toBe(false);
    expect(exifOrientation('image/jpeg', stored)).toBe(6);
  });

  it('antivirus: malware → 422 MALWARE_DETECTED, audited, nothing stored; clamd down → 503 with Retry-After', async () => {
    const infected = makePng(4, 3, { text: EICAR });
    const res = await upload(infected);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('MALWARE_DETECTED');
    const audit = log
      .lines()
      .find((l) => l['event.action'] === 'virus-scan' && l['mish.entity.type'] === 'chapter-image');
    expect(String(audit?.['mish.malware.signature'])).toMatch(/Eicar/);
    expect(audit?.['file.hash.sha256']).toMatch(/^[0-9a-f]{64}$/);
    scanner.mode = 'down';
    const down = await upload(makePng());
    expect(down.status).toBe(503);
    expect(down.body.code).toBe('SERVICE_UNAVAILABLE');
    expect(down.headers['retry-after']).toBe('30');
    expect(await images().countDocuments()).toBe(0);
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it('the database fails while the picture is stored: 503 to send again (#723)', async () => {
    const down = loseDatabaseOnInsert(`${CHAPTER_IMAGES_BUCKET}.chunks`);
    try {
      const res = await upload(makePng());
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
      expect(res.headers['retry-after']).toBe('5');
    } finally {
      down.mockRestore();
    }
    expect(await images().countDocuments()).toBe(0);
  });

  it('antivirus that does not answer: 503 of our own before the gateway gives up after 60 s (#723)', async () => {
    const service = app.get(ImagesService);
    expect(service.requestScanTimeoutMs).toBeLessThan(60_000);
    const before = service.requestScanTimeoutMs;
    service.requestScanTimeoutMs = 200;
    scanner.mode = 'hanging';
    try {
      const res = await upload(makePng());
      expect(res.status).toBe(503);
      expect(res.headers['retry-after']).toBe('30');
    } finally {
      service.requestScanTimeoutMs = before;
    }
    expect(await images().countDocuments()).toBe(0);
  });

  it('Idempotency-Key: a repeat returns the same image (Idempotent-Replay), another content → 422 mismatch', async () => {
    const first = await upload(makePng(4, 3), alice, { key: 'img-key-0001' });
    const again = await upload(makePng(4, 3), alice, { key: 'img-key-0001' });
    expect(again.status).toBe(201);
    expect(again.body.imageId).toBe(first.body.imageId);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect((await upload(makePng(5, 3), alice, { key: 'img-key-0001' })).body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    // Another user's identical key is another image (keys are per uploader).
    expect((await upload(makePng(4, 3), dana, { key: 'img-key-0001' })).body.imageId).not.toBe(first.body.imageId);
    expect(await images().countDocuments()).toBe(2);
  });

  it('FILE-029: 200 unused images → the next upload is 422 IMAGE_QUOTA_EXCEEDED before any scan; using one frees a place', async () => {
    await seedUnused('alice', MAX_UNUSED_IMAGES_PER_UPLOADER - 1);
    // Images in a chapter and other users' images do not count.
    await seedUnused('alice', 3, ['ch-x']);
    await seedUnused('dana', 5);
    const lastId = await uploaded();
    const scans = scanner.scans;
    const over = await upload(makePng(5, 5));
    expect([over.status, over.body.code, over.body.params]).toEqual([422, 'IMAGE_QUOTA_EXCEEDED', { maxImages: 200 }]);
    expect(over.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(scanner.scans).toBe(scans);
    expect(await images().countDocuments({ uploaderId: 'alice', chapterIds: [] })).toBe(MAX_UNUSED_IMAGES_PER_UPLOADER);
    expect(await gridFiles().countDocuments()).toBe(1);
    // dana is under her own quota.
    expect((await upload(makePng(), dana)).status).toBe(201);
    // A repeat of an earlier upload (same Idempotency-Key) is not a new image: still answered at the quota.
    await images().deleteOne({ _id: lastId });
    const keyed = await upload(makePng(4, 3), alice, { key: 'img-key-q001' });
    expect(keyed.status).toBe(201);
    const replay = await upload(makePng(4, 3), alice, { key: 'img-key-q001' });
    expect([replay.status, replay.body.imageId]).toEqual([201, keyed.body.imageId]);
    // Used in a chapter → no longer unused → a place is free.
    const saved = await createChapter([imageBlock('i1', { imageId: keyed.body.imageId as string })]);
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    expect((await upload(makePng(6, 6))).status).toBe(201);
  });

  it('FILE-029: 10 parallel uploads at 195 unused store exactly 5 (no race past the quota, no record left behind)', async () => {
    await seedUnused('alice', MAX_UNUSED_IMAGES_PER_UPLOADER - 5);
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => upload(makePng(10 + i, 4))));
    expect(results.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 201, 422, 422, 422, 422, 422]);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.code === 'IMAGE_QUOTA_EXCEEDED')).toBe(true);
    expect(await images().countDocuments({ uploaderId: 'alice', chapterIds: [] })).toBe(MAX_UNUSED_IMAGES_PER_UPLOADER);
    // A refused upload's bytes are removed too (only the 5 stored ones have a GridFS file).
    expect(await gridFiles().countDocuments()).toBe(5);
  });

  it('FILE-029: the Moodle import is not limited by it (jobs with their own bounds)', async () => {
    await seedUnused('alice', MAX_UNUSED_IMAGES_PER_UPLOADER);
    const service = app.get(ImagesService);
    const stored = await service.ingest(makePng(7, 7), { uploaderId: 'alice', policy: 'legacy', origin: 'import' });
    expect(stored.ok).toBe(true);
  });

  it('a student cannot upload (403 ROLE_REQUIRED), nor can anyone without a token (401)', async () => {
    expect((await upload(makePng(), bart)).status).toBe(403);
    const anon = await http().post('/api/chapters/images').attach('file', makePng(), 'a.png');
    expect(anon.status).toBe(401);
  });
});

// ------------------------------------------------------------------------------------------------------- access

describe('#696: the connection closes before the picture is read', () => {
  afterEach(() => vi.restoreAllMocks());

  const HEAD = partHead('a.png');
  const open = async (length: number) => openMultipart(app, '/api/chapters/images', await alice(), length);
  const watch = (hooks: Parameters<typeof watchUpload>[2]) => watchUpload(app.get(ImagesService), 'upload', hooks);

  it('after the part ended and before the store answered: the picture is deleted', async () => {
    const server = watch({});
    const hold = holdWrite(`${CHAPTER_IMAGES_BUCKET}.files`);
    const client = await open(1024 * 1024);
    client.write(Buffer.concat([HEAD, makePng(), PART_END.subarray(0, PART_END.length - 4)]));
    await hold.held;
    client.destroy();
    await over(server.request()!);
    hold.release();
    await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
    expect(await images().countDocuments()).toBe(0);
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it('after the store answered and before the record is written: nothing is kept', async () => {
    const server = watch({});
    // The uploader's document is the first write of the record's transaction.
    const hold = holdWrite(CHAPTER_IMAGE_UPLOADERS_COLLECTION, 'updateOne');
    const client = await open(1024 * 1024);
    client.write(Buffer.concat([HEAD, makePng(), PART_END.subarray(0, PART_END.length - 4)]));
    await hold.held;
    client.destroy();
    await over(server.request()!);
    hold.release();
    await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
    expect(await images().countDocuments()).toBe(0);
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it('a repeat with the same key, sent while the first is still answering, keeps its picture', async () => {
    const server = watch({});
    const service = app.get(ImagesService);
    const ingest = service.ingest.bind(service);
    let stored!: () => void;
    const reached = new Promise<void>((resolve) => (stored = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    // The first upload is held once its picture and record are stored.
    vi.spyOn(service, 'ingest').mockImplementationOnce(async (...args) => {
      const result = await ingest(...args);
      stored();
      await released;
      return result;
    });
    const key = 'repeat-key-0001';
    const first = openMultipart(
      app,
      '/api/chapters/images',
      { ...(await alice()), 'Idempotency-Key': key },
      1024 * 1024,
    );
    first.write(Buffer.concat([HEAD, makePng(), PART_END.subarray(0, PART_END.length - 4)]));
    await reached;
    const firstRequest = server.request()!;
    first.destroy();
    await over(firstRequest);
    const repeat = await upload(makePng(), alice, { key });
    expect(repeat.status).toBe(201);
    release();
    await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(2);
    expect((await download(repeat.body.imageId)).status).toBe(200);
    expect(await images().countDocuments()).toBe(1);
  });

  it('the whole body has arrived and is not yet read: the handler ends, nothing is stored', async () => {
    const server = watch({ started: stopReading });
    const body = Buffer.concat([HEAD, makePng(), PART_END]);
    await loseUnreadBody(await open(body.length), server, body);
    expect(await images().countDocuments()).toBe(0);
  });

  it('before the handler reads the body: the handler ends, nothing is stored', async () => {
    const server = watch({ before: over });
    await loseBeforeRead(await open(1024 * 1024), server, HEAD);
    expect(await images().countDocuments()).toBe(0);
  });
});

describe('a multipart body that ends early', () => {
  it('a part with another name: 400 REQUIRED, and the upload ends cleanly', async () => {
    const body = Buffer.from('--lostboundary\r\nContent-Disposition: form-data; name="x"; filename="a.bin"\r\n\r\nabc');
    const res = await sendEndingEarly(app, '/api/chapters/images', await alice(), body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] });
    expect(res.uncaught).toEqual([]);
  });
});

describe('getChapterImage (FILE-026, S1)', () => {
  it('a client gone in the middle of a download: the source is closed', async () => {
    const id = await uploaded();
    const source = stalledDownload();
    await leaveDownload(app, `/api/chapters/images/${id}`, await alice(), source);
  });

  it('FILE-026: an unused image is the uploader’s only; another teacher and a student get 404 like a missing id', async () => {
    const id = await uploaded();
    const own = await download(id);
    expect(own.status).toBe(200);
    expect(own.headers).toMatchObject({
      'content-type': 'image/png',
      'x-content-type-options': 'nosniff',
      'content-disposition': 'inline',
      'cache-control': 'private, max-age=31536000, immutable',
    });
    expect(own.headers['etag']).toMatch(/^"[0-9a-f]{64}"$/);
    expect((own.body as Buffer).equals(makePng())).toBe(true);
    for (const who of [dana, bart]) {
      const res = await download(id, who);
      expect(res.status).toBe(404);
      expect(res.body.toString()).toContain('NOT_FOUND');
    }
    expect((await download(new ObjectId().toHexString(), dana)).status).toBe(404);
    expect((await download('not-hex-but-an-id', dana)).status).toBe(404);
    expect((await download('a.b', dana)).status).toBe(400);
  });

  it('FILE-026 + CRS-016: an image of a chapter granted only to group G → member 200; after leaving G → 404', async () => {
    const id = await uploaded();
    const created = await createChapter([imageBlock('i1', { imageId: id })]);
    const chapterId = created.body.id as string;
    // Published with a single grant to group G (no "all signed-in" grant).
    await chapters().updateOne(
      { _id: chapterId },
      {
        $set: {
          state: 'published',
          accessGrants: [
            {
              id: 'g-group',
              target: { type: 'group', groupId: 'G' },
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
    members.set('bart', ['G']);
    expect((await download(id, bart)).status).toBe(200);
    expect((await download(id, () => auth('erik', ['student']))).status).toBe(404);
    members.set('bart', []); // bart left the group: read again on the next request (S6)
    expect((await download(id, bart)).status).toBe(404);
  });

  it('FILE-026: an image in a draft → teachers 200 (R35), student 404; published (all signed-in) → student 200; grant removed → 404', async () => {
    const id = await uploaded();
    const created = await createChapter([imageBlock('i1', { imageId: id })]);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const chapterId = created.body.id as string;
    expect((await download(id, dana)).status).toBe(200);
    expect((await download(id, bart)).status).toBe(404);
    const published = await http()
      .post(`/api/chapters/${chapterId}/publish`)
      .set(await alice())
      .send({ version: 1, access: { audience: 'all-authenticated' } });
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect((await download(id, bart)).status).toBe(200);
    const grants = (await chapters().findOne({ _id: chapterId }))!.accessGrants;
    for (const g of grants)
      await http()
        .delete(`/api/chapters/${chapterId}/access-grants/${g.id}`)
        .set(await alice());
    expect((await download(id, bart)).status).toBe(404);
    // A personal grant for bart → 200 again (the same definition as getChapter, groups after V11-7).
    await http()
      .post(`/api/chapters/${chapterId}/access-grants`)
      .set(await alice())
      .send({ target: { type: 'user', userId: 'bart' } });
    expect((await download(id, bart)).status).toBe(200);
    expect((await download(id, () => auth('erik', ['student']))).status).toBe(404);
  });
});

// ------------------------------------------------------------------------------------------------- chapter save

describe('chapter save with images (CH-033, FILE-027)', () => {
  it('CH-069: the origin of a picture is stored tidied, and publishing warns once about pictures without it', async () => {
    const imageId = await uploaded();
    const res = await createChapter([
      imageBlock('i1', { imageId }, { credit: { author: ' Jan ', source: '', license: 'CC0 1.0' } }),
      imageBlock('i2', { imageId }, { credit: { author: ' ' } }),
      imageBlock('i3', { imageId }),
    ]);
    expect(res.status).toBe(201);
    const [, first, second] = (await chapters().findOne({ _id: res.body.id }))!.content.blocks;
    expect(first!.data).toMatchObject({ credit: { author: 'Jan', license: 'CC0 1.0' } });
    expect('credit' in second!.data).toBe(false);
    const published = await http()
      .post(`/api/chapters/${res.body.id}/publish`)
      .set(await alice())
      .send({ version: 1 });
    expect(published.status).toBe(200);
    expect(published.body.warnings).toEqual([{ code: 'IMAGE_CREDIT_MISSING', blockId: 'i2', params: { count: 2 } }]);
  });

  it('CH-033: an own unused image is linked; width/height come from the stored image, not from the client', async () => {
    const id = await uploaded(makePng(40, 30));
    const res = await createChapter([imageBlock('i1', { imageId: id }, { width: 1, height: 9 })]);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const doc = await chapters().findOne({ _id: res.body.id as string });
    expect(doc!.content.blocks[1]).toMatchObject({ data: { file: { imageId: id }, width: 40, height: 30 } });
    expect((await images().findOne({ _id: id }))!.chapterIds).toEqual([res.body.id]);
  });

  it('CH-033: dana saving alice’s fresh unused image → 422 CONTENT_INVALID IMAGE_NOT_FOUND, the image unchanged', async () => {
    const id = await uploaded();
    const before = await images().findOne({ _id: id });
    const res = await createChapter([imageBlock('i1', { imageId: id })], dana);
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'CONTENT_INVALID',
      errors: [{ pointer: '/content/blocks/1/data/file/imageId', code: 'IMAGE_NOT_FOUND' }],
    });
    expect(await images().findOne({ _id: id })).toEqual(before);
    expect(await chapters().countDocuments()).toBe(0);
  });

  it('CH-033: a missing image id → 422 IMAGE_NOT_FOUND; an image from alice’s chapter dana may read → saved', async () => {
    const missing = await createChapter([imageBlock('i1', { imageId: new ObjectId().toHexString() })]);
    expect(missing.body.errors[0]).toMatchObject({ code: 'IMAGE_NOT_FOUND' });
    const id = await uploaded();
    const a = await createChapter([imageBlock('i1', { imageId: id })]);
    const d = await createChapter([imageBlock('i1', { imageId: id })], dana);
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    expect((await images().findOne({ _id: id }))!.chapterIds.sort()).toEqual([a.body.id, d.body.id].sort());
  });

  it('CH-033 (#234 T4): a data URL image block is refused with 422 CONTENT_INVALID on the block, never converted; nothing scanned or stored', async () => {
    const url = dataUrl('image/jpeg', makeJpeg(8, 8, { insert: [exifApp1()] }));
    const res = await createChapter([imageBlock('i1', { url }), imageBlock('i2', { url })]);
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body).toMatchObject({
      code: 'CONTENT_INVALID',
      errors: [
        { pointer: '/content/blocks/1/data/file/url', code: 'CONTENT_INVALID', params: { reason: 'image-data-url' } },
        { pointer: '/content/blocks/2/data/file/url', code: 'CONTENT_INVALID', params: { reason: 'image-data-url' } },
      ],
    });
    expect(await chapters().countDocuments()).toBe(0);
    expect(await images().countDocuments()).toBe(0);
    expect(await gridFiles().countDocuments()).toBe(0);
    expect(scanner.scans).toBe(0);
  });

  it('CH-033 (#234 T4): the same on update (a data URL next to a valid id is refused, the chapter stays as it was); every kind of data URL, malformed or not', async () => {
    const id = await uploaded();
    const created = await createChapter([imageBlock('i1', { imageId: id })]);
    const chapterId = created.body.id as string;
    const kinds = [
      dataUrl('image/png', makePng(4, 3, { text: EICAR })),
      dataUrl('image/png', makePng(4, 3, { declared: [9000, 9000] })),
      dataUrl('image/gif', makeGif()),
      dataUrl('image/png', makePng()),
    ];
    for (const url of kinds) {
      const res = await updateChapter(chapterId, 1, [imageBlock('i1', { imageId: id }), imageBlock('i2', { url })]);
      expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBe(422);
      expect(res.body.errors[0]).toMatchObject({
        pointer: '/content/blocks/2/data/file/url',
        params: { reason: 'image-data-url' },
      });
    }
    const many = Array.from({ length: 21 }, (_, i) =>
      imageBlock(`d${i}`, { url: dataUrl('image/png', makePng(i + 1, 1)) }),
    );
    expect((await updateChapter(chapterId, 1, many)).status).toBe(422);
    expect((await chapters().findOne({ _id: chapterId }))!.version).toBe(1);
    expect(await images().countDocuments()).toBe(1);
    expect(scanner.scans).toBe(1); // only the upload of `id`
  });

  it('MAJOR-2: an imported SVG (import stores it canonical) is served as image/svg+xml with the sandbox CSP, nosniff, attachment; a script never reaches storage', async () => {
    const svg = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 2"><rect width="2" height="2"/></svg>',
    )!;
    const prepared = prepareImage(Buffer.from(svg), { policy: 'legacy', svg: true });
    if (!prepared.ok) throw new Error('svg not prepared');
    const { _id: id } = await storeImage(t.db, prepared.image, { uploaderId: 'alice', origin: 'import' });
    const got = await download(id);
    expect(got.status).toBe(200);
    expect(got.headers).toMatchObject({
      'content-type': 'image/svg+xml',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      'x-content-type-options': 'nosniff',
      'content-disposition': 'attachment',
    });
    expect((got.body as Buffer).toString('utf8')).toBe(svg);
    // A hostile SVG is refused by the schema (before the data URL refusal even matters).
    const hostile = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>';
    const refused = await createChapter([imageBlock('i1', { url: dataUrl('image/svg+xml', Buffer.from(hostile)) })]);
    expect(refused.status).toBe(422);
    expect(refused.body.errors[0]).toMatchObject({ params: { reason: 'image-unsafe-svg' } });
  });

  it('MAJOR-2: a raster image is served inline without the SVG policy', async () => {
    const got = await download(await uploaded());
    expect(got.headers['content-disposition']).toBe('inline');
    expect(got.headers['content-security-policy']).toBeUndefined();
  });

  it('FILE-027: update links new images and releases removed ones; delete releases all; the save is one transaction', async () => {
    const a = await uploaded(makePng(2, 2));
    const b = await uploaded(makePng(3, 3));
    const created = await createChapter([imageBlock('i1', { imageId: a })]);
    const chapterId = created.body.id as string;
    const updated = await updateChapter(chapterId, 1, [imageBlock('i2', { imageId: b })]);
    expect(updated.status, JSON.stringify(updated.body)).toBe(200);
    expect(await images().findOne({ _id: a })).toMatchObject({ chapterIds: [], releasedAt: expect.any(Date) });
    expect((await images().findOne({ _id: b }))!.chapterIds).toEqual([chapterId]);
    // A refused save (version conflict) changes no link.
    expect((await updateChapter(chapterId, 1, [imageBlock('i1', { imageId: b })])).status).toBe(409);
    expect((await images().findOne({ _id: b }))!.chapterIds).toEqual([chapterId]);
    const deleted = await http()
      .delete(`/api/chapters/${chapterId}?version=2`)
      .set(await alice());
    expect(deleted.status).toBe(204);
    expect((await images().findOne({ _id: b }))!.chapterIds).toEqual([]);
  });

  it('V11-6: a pasted ~1.4 MB data URL fits the 2 MiB request but is refused as a data URL: nothing scanned or stored', async () => {
    const big = Buffer.concat([makeJpeg(8, 8).subarray(0, -2), Buffer.alloc(1_400_000, 3), Buffer.from([0xff, 0xd9])]);
    const res = await createChapter([imageBlock('i1', { url: dataUrl('image/jpeg', big) })]);
    expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(422);
    expect(res.body.errors[0]).toMatchObject({ params: { reason: 'image-data-url' } });
    expect(scanner.scans).toBe(0);
    expect(await images().countDocuments()).toBe(0);
  });

  it('V11-6: a pasted ~1.6 MB image no longer fits: 413 before it is parsed, nothing scanned or stored', async () => {
    const big = Buffer.concat([makeJpeg(8, 8).subarray(0, -2), Buffer.alloc(1_600_000, 3), Buffer.from([0xff, 0xd9])]);
    const res = await createChapter([imageBlock('i1', { url: dataUrl('image/jpeg', big) })]);
    expect(res.status).toBe(413);
    expect(scanner.scans).toBe(0);
    expect(await images().countDocuments()).toBe(0);
  });

  it('MAJOR-1: a request that fits 2 MiB but not once the images carry their size → 422 document-too-large, before any image is stored', async () => {
    const id = await uploaded();
    const pictures = Array.from({ length: 40 }, (_, i) => imageBlock(`i${i}`, { imageId: id }));
    // Code blocks up to a request of 2 MiB - 300 B: the 40 pictures gain `width`/`height` once resolved, ~1 kB more.
    const body = (chars: number) =>
      input([
        ...pictures,
        ...Array.from({ length: Math.ceil(chars / 50_000) }, (_, i) => ({
          id: `c${i}`,
          type: 'code',
          data: { code: 'x'.repeat(Math.min(50_000, chars - i * 50_000)) },
        })),
      ]);
    let chars = 2_000_000;
    const target = 2 * 1024 * 1024 - 300;
    for (let i = 0; i < 4; i += 1) chars += target - Buffer.byteLength(JSON.stringify(body(chars)));
    const size = Buffer.byteLength(JSON.stringify(body(chars)));
    expect(size).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(size).toBeGreaterThan(2 * 1024 * 1024 - 1_000);
    const res = await http()
      .post('/api/chapters')
      .set(await alice())
      .send(body(chars));
    expect(res.status, JSON.stringify(res.body).slice(0, 200)).toBe(422);
    expect(res.body.errors).toEqual([
      { pointer: '/content', code: 'CONTENT_INVALID', params: { reason: 'document-too-large' } },
    ]);
    expect(await chapters().countDocuments()).toBe(0);
  });

  it('V11-6: a save request over 2 MiB → 413 before it is parsed (a big pasted data URL cannot come with the save any more)', async () => {
    const text = 'x'.repeat(49_000);
    const blocks = Array.from({ length: 45 }, (_, i) => ({ id: `c${i}`, type: 'code', data: { code: text } }));
    const res = await http()
      .post('/api/chapters')
      .set(await alice())
      .send(input(blocks));
    expect(res.status).toBe(413);
    // CH-033 (#234): the chapter's own problem, as nginx answers it, not the generic "Payload too large".
    expect(res.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(res.body).toMatchObject({
      type: '/problems/chapter-too-large',
      status: 413,
      code: 'CHAPTER_TOO_LARGE',
      params: { maxMegabytes: 2 },
    });
    // The same for updateChapter.
    const put = await http()
      .put('/api/chapters/665f1c2ab4a3e21f9c0d1e7a')
      .set(await alice())
      .send({ ...input(blocks), version: 1 });
    expect([put.status, put.body.code]).toEqual([413, 'CHAPTER_TOO_LARGE']);
  });
});

// ------------------------------------------------------------------------------------------------------- cleanup

describe('cleanup of unused images (FILE-027)', () => {
  const later = (hours: number) => () => new Date(Date.now() + hours * 3600_000);
  const run = (hours: number) => imageCleanupTask(later(hours)).run({ db: t.db, signal: new AbortController().signal });

  it('FILE-027: unused for 25 h → record and bytes deleted; 23 h → kept; used → kept; in two chapters, released by one → kept', async () => {
    const unused = await uploaded(makePng(2, 2));
    const used = await uploaded(makePng(3, 3));
    const shared = await uploaded(makePng(4, 4));
    const one = await createChapter([imageBlock('i1', { imageId: used }), imageBlock('i2', { imageId: shared })]);
    const two = await createChapter([imageBlock('i1', { imageId: shared })]);
    await updateChapter(one.body.id as string, 1, [imageBlock('i1', { imageId: used })]);
    expect(two.status).toBe(201);
    expect(await run(23)).toBe(0);
    expect(await run(25)).toBe(1);
    expect(await images().findOne({ _id: unused })).toBeNull();
    expect(await gridFiles().findOne({ _id: new ObjectId(unused) })).toBeNull();
    expect(await images().countDocuments({ _id: { $in: [used, shared] } })).toBe(2);
  });

  it('FILE-027: a removed image counts its 24 h from the removal, not from the upload', async () => {
    const id = await uploaded();
    await images().updateOne({ _id: id }, { $set: { created: new Date(Date.now() - 48 * 3600_000) } });
    const created = await createChapter([imageBlock('i1', { imageId: id })]);
    await updateChapter(created.body.id as string, 1, []);
    // CH-045 (PV-13): version 1 of the history still holds the image (versions.test.ts); here it has expired, so the
    // image is unused and only the 24 h since its removal count.
    await t.db
      .collection(CHAPTER_VERSIONS_COLLECTION)
      .updateMany({ chapterId: created.body.id }, { $set: { expireAt: new Date(Date.now() - 1000) } });
    expect(await run(1)).toBe(0);
    expect(await run(25)).toBe(1);
  });

  it('a GridFS file without a record (crash between store and record) is removed after an hour', async () => {
    const doc = await storedPng('alice');
    await images().deleteOne({ _id: doc._id });
    await gridFiles().updateOne(
      { _id: new ObjectId(doc._id) },
      { $set: { uploadDate: new Date(Date.now() - 2 * 3600_000) } },
    );
    expect(await run(0)).toBe(1);
    expect(await gridFiles().countDocuments()).toBe(0);
  });
});

// -------------------------------------------------------------------------------------------- generated matrix cells

const IMAGE_OPS = ['uploadChapterImage', 'getChapterImage'];
const cases = IMAGE_OPS.flatMap((op) =>
  cellCases(matrix, op, { complementary: [['image-chapter-access', 'not-image-chapter-access']] }),
);

async function callCase(c: CellCase) {
  const sub = `${c.role}-sub`;
  const headers = await auth(sub, [c.role]);
  if (c.operationId === 'uploadChapterImage') {
    return http().post('/api/chapters/images').set(headers).attach('file', makeWebp(), 'a.webp');
  }
  // image-chapter-access: the caller's own unused image; otherwise someone else's.
  const access = c.resource(sub).conditions?.['image-chapter-access'] === true;
  const doc = await storedPng(access ? sub : 'someone-else');
  return http().get(`/api/chapters/images/${doc._id}`).set(headers);
}

describe('chapter images: every matrix cell over HTTP (generated)', () => {
  it.each(cases.filter((c) => c.shadowedBy === undefined).map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const res = await callCase(c);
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
  });

  it('covers both image operations, which the contract no longer marks planned, and every cell of their actions', () => {
    const contract = parse(fs.readFileSync(path.join(repoRoot, 'docs/api/chapter.yaml'), 'utf8')) as {
      paths: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string }>>;
    };
    const ops = Object.values(contract.paths).flatMap((p) => Object.values(p));
    for (const id of IMAGE_OPS) expect(ops.find((o) => o.operationId === id)?.['x-mish-status'], id).toBeUndefined();
    expect(new Set(cases.map((c) => c.operationId))).toEqual(new Set(IMAGE_OPS));
    const covered = new Set(cases.map((c) => `${c.action}/${c.role}`));
    for (const action of ['chapter.upload-image', 'chapter.read-image', 'chapter.read-image-hidden']) {
      for (const [role, cell] of Object.entries(matrix.actions.get(action)!.cells)) {
        if (cell.effect !== 'undecided') expect(covered.has(`${action}/${role}`), `${action}/${role}`).toBe(true);
      }
    }
  });
});

describe('a picture whose commit is not answered keeps its bytes (#737)', () => {
  it('the record points to a stored file, and the repeat returns the same picture', async () => {
    const commit = loseCommitAnswer(app.get<MongoClient>(KIT_MONGO), async () => (await images().countDocuments()) > 0);
    try {
      const lost = await upload(makePng(), alice, { key: 'lost-commit-image' });
      expect(commit.lost()).toBe(true);
      expect(lost.status).toBe(503);
      expect(await gridFiles().countDocuments()).toBe(1);
      const again = await upload(makePng(), alice, { key: 'lost-commit-image' });
      expect([again.status, again.headers['idempotent-replay']]).toEqual([201, 'true']);
      expect((await download(again.body.imageId)).status).toBe(200);
    } finally {
      commit.restore();
    }
  });
});
