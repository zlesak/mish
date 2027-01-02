import 'reflect-metadata';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO } from '@mish/service-kit';
import { loseCommitAnswer } from '../../../lost-commit';
import type { Readable } from 'node:stream';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Collection, GridFSBucket, ObjectId, type GridFSFile } from 'mongodb';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { defaultFlagValues } from '@mish/flags';
import {
  CleanupRegistry,
  JOBS_COLLECTION,
  loadMatrix,
  OUTBOX_COLLECTION,
  QueueWorker,
  ServiceKitModule,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { FlagsModule } from '../../../../src/modules/flags';
import { ModelsPublicApi } from '../../../../src/modules/models';
import {
  OperationsModule,
  OperationsService,
  type OperationResource,
  type OperationState,
} from '../../../../src/modules/operations';
import { CHAPTERS_COLLECTION, type ChapterDocument } from '../../../../src/modules/chapters/chapter';
import { ChaptersModule } from '../../../../src/modules/chapters/index';
import { ChapterTextSearch, OwnerDirectory } from '../../../../src/modules/chapters/ports';
import { ChaptersService, type ImportWorker } from '../../../../src/modules/chapters/chapters.service';
import { MoodleImportService } from '../../../../src/modules/chapters/import/import.service';
import { importCleanupTask } from '../../../../src/modules/chapters/import/cleanup';
import {
  IMPORT_FILES_BUCKET,
  IMPORTS_COLLECTION,
  importBucket,
  type ImportDocument,
} from '../../../../src/modules/chapters/import/import-store';
import {
  IMPORT_OPTIONS,
  IMPORT_VIRUS_SCANNER,
  importOptionsSchema,
  type ImportOptions,
} from '../../../../src/modules/chapters/import/options';
import { loseDatabaseOnInsert } from '../../../shared/database-down';
import { failFinalWrite } from '../../../shared/final-write';
import { bookArchive, buildZip, manifest, type FixtureEntry } from './zip.fixture';
import {
  loseBeforeRead,
  loseUnreadBody,
  openMultipart,
  over,
  PART_END,
  holdCall,
  holdWrite,
  partHead,
  sendEndingEarly,
  stopReading,
  watchUpload,
} from '../../../shared/lost-connection';

// importChapterFromMoodle end to end on a Testcontainers Mongo replica set (M2-11): upload with the model first, the
// operation with VIRUS_SCAN (fake scanner here; real clamd with EICAR in import-clamd.test.ts), the bounded import,
// the draft chapter in a fenced transaction, idempotency, the #115 samples through the API, refusals of the request
// and the cleanup of archives (AS-06).

vi.setConfig({ testTimeout: 30_000 });

const OPERATIONS_COLLECTION = 'operations';
interface OperationDocument {
  _id: string;
  kind: string;
  state: OperationState;
  resource: OperationResource | null;
  result?: Record<string, unknown>;
  error: { code: string; params?: Record<string, unknown>; errors?: { code: string; pointer?: string }[] } | null;
}

class FakeScanner implements VirusScanner {
  mode: 'clean' | 'infected' | 'size-limit' | 'unavailable' = 'clean';
  async scan(content: Readable | Buffer): Promise<ScanVerdict> {
    if (!Buffer.isBuffer(content)) for await (const _ of content); // read it all, like clamd
    if (this.mode === 'infected') return { verdict: 'infected', signature: 'Eicar-Test-Signature' };
    if (this.mode === 'size-limit')
      return { verdict: 'error', reason: 'size-limit', detail: 'Heuristics.Limits.Exceeded' };
    if (this.mode === 'unavailable') return { verdict: 'error', reason: 'unavailable', detail: 'connect ECONNREFUSED' };
    return { verdict: 'clean' };
  }
}

const models = new Set(['m-pub']);
const fakeModels: ModelsPublicApi = {
  getModelForQuiz: async () => null,
  getPublishedModels: async (ids) => ids.filter((id) => models.has(id)).map((id) => ({ id, name: id, version: 1 })),
  getAreas: async (id) => (models.has(id) ? {} : null),
  findModelIdsByName: async () => [],
  getPictureIds: async () => new Map(),
  getModelNames: async () => new Map(),
};

@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
  exports: [ChapterTextSearch],
})
class FakeTextSearchModule {}

const MAX_BYTES = 4 * 1024 * 1024;
const scanner = new FakeScanner();
const log = captureLogger();
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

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
          QUEUE_MAX_CONCURRENCY: '4',
          CLEANUP_INTERVAL_S: '86400',
        }),
        matrix: loadMatrix(),
        logger: log.logger,
        keys: issuer.keys,
      }),
      FlagsModule.forRoot(defaultFlagValues()),
      OperationsModule,
      FakeTextSearchModule,
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue(fakeModels)
    .overrideProvider(OwnerDirectory)
    .useValue({ isTeacher: async () => true, displayNames: async () => new Map(), profiles: async () => new Map() })
    .overrideProvider(IMPORT_VIRUS_SCANNER)
    .useValue(scanner)
    .overrideProvider(IMPORT_OPTIONS)
    .useValue(importOptionsSchema.parse({ MOODLE_IMPORT_MAX_BYTES: String(MAX_BYTES) }))
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.listen(0, '127.0.0.1');
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  scanner.mode = 'clean';
  for (const c of [
    CHAPTERS_COLLECTION,
    IMPORTS_COLLECTION,
    OPERATIONS_COLLECTION,
    JOBS_COLLECTION,
    OUTBOX_COLLECTION,
    `${IMPORT_FILES_BUCKET}.files`,
    `${IMPORT_FILES_BUCKET}.chunks`,
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[] = ['teacher']) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
let keyN = 0;
const key = () => `import-key-${++keyN}-abcdef`;
const ops = () => t.db.collection<OperationDocument>(OPERATIONS_COLLECTION);
const chapters = () => t.db.collection<ChapterDocument>(CHAPTERS_COLLECTION);
const archives = () => t.db.collection<GridFSFile>(`${IMPORT_FILES_BUCKET}.files`);

async function importZip(
  zip: Buffer,
  options: { sub?: string; idem?: string; model?: string; roles?: string[]; fileName?: string } = {},
) {
  return http()
    .post('/api/chapters/imports/moodle')
    .set(await auth(options.sub ?? 'alice', options.roles))
    .set('Idempotency-Key', options.idem ?? key())
    .field('mainModelId', options.model ?? 'm-pub')
    .attach('file', zip, options.fileName ?? 'kniha.zip');
}

async function settle(operationId: string, timeout = ciMs(15_000)): Promise<OperationDocument> {
  await expect
    .poll(async () => (await ops().findOne({ _id: operationId }))?.state, { timeout })
    .toMatch(/succeeded|failed|cancelled/);
  // The clean-up of an operation runs after its final state: wait for the attempt to end, too.
  await expect
    .poll(
      async () =>
        (await t.db.collection<{ _id: string; state: string }>(JOBS_COLLECTION).findOne({ _id: operationId }))?.state,
    )
    .not.toBe('running');
  return (await ops().findOne({ _id: operationId }))!;
}

const oneChapter = (html: string | Buffer, extra: FixtureEntry[] = []) =>
  buildZip([
    {
      name: 'imsmanifest.xml',
      data: manifest({ items: [{ ref: 'r1', title: 'Sub' }], resources: [{ id: 'r1', href: 'p.html' }] }),
    },
    { name: 'p.html', data: html },
    ...extra,
  ]);

describe('importChapterFromMoodle: a book becomes a draft chapter', () => {
  it('202 with the operation; succeeded → draft chapter of alice with the model, summary in result, archive gone', async () => {
    const res = await importZip(bookArchive());
    expect(res.status).toBe(202);
    expect(res.headers['location']).toBe(`/api/operations/${res.body.id}`);
    expect(res.body).toMatchObject({ kind: 'chapter-import-moodle', state: 'queued', resource: { type: 'chapter' } });
    const op = await settle(res.body.id);
    expect(op.error).toBeNull();
    expect(op.state).toBe('succeeded');
    const chapterId = op.resource!.id;
    expect(op.resource).toMatchObject({ type: 'chapter', id: chapterId, location: `/api/chapters/${chapterId}` });
    expect(op.result).toMatchObject({ chapterId, subchapters: 2, images: 4 });
    const chapter = (await chapters().findOne({ _id: chapterId }))!;
    expect(chapter).toMatchObject({
      name: 'Kosti lebky',
      state: 'draft',
      ownerId: 'alice',
      creatorId: 'alice',
      mainModelId: 'm-pub',
      version: 1,
    });
    expect(JSON.stringify(chapter.content)).not.toMatch(/<script|onerror|onload|javascript:/i);
    // R58 (V11-5): the images are chapter image files of alice linked to the chapter; the content holds only ids.
    expect(JSON.stringify(chapter.content)).not.toContain('data:image');
    const imageIds = chapter.content.blocks.flatMap((b) =>
      b.type === 'image' && 'imageId' in b.data.file ? [b.data.file.imageId] : [],
    );
    expect(imageIds).toHaveLength(4);
    const stored = await t.db
      .collection<{ _id: string; contentType: string; uploaderId: string; chapterIds: string[]; origin: string }>(
        'chapter_images',
      )
      .find({ _id: { $in: imageIds } })
      .toArray();
    // lebka.png is used twice (the image and the link "Otevřít obrázek"): one file.
    expect(stored.map((i) => i.contentType).sort()).toEqual(['image/gif', 'image/png', 'image/svg+xml']);
    expect(stored.every((i) => i.uploaderId === 'alice' && i.origin === 'import')).toBe(true);
    expect(stored.every((i) => i.chapterIds.length === 1 && i.chapterIds[0] === chapterId)).toBe(true);
    // The archive is needed only while the import runs.
    expect(await archives().countDocuments()).toBe(0);
    expect((await t.db.collection<ImportDocument>(IMPORTS_COLLECTION).findOne({}))?.state).toBe('done');
    // The same events as createChapter (search index, model usage).
    const events = await t.db.collection(OUTBOX_COLLECTION).find({ 'envelope.aggregate.id': chapterId }).toArray();
    expect(events.map((e) => (e as unknown as { envelope: { type: string } }).envelope.type).sort()).toEqual([
      'ChapterCreated',
      'ChapterModelsChanged',
    ]);
    // Readable through the normal API as alice's draft.
    const read = await http()
      .get(`/api/chapters/${chapterId}`)
      .set(await auth('alice'));
    expect(read.status).toBe(200);
    expect(read.body.content.blocks[0]).toMatchObject({ type: 'header', data: { level: 1, text: 'Mozkovna' } });
  });

  it('OPS-006: the same key and archive returns the same operation; another archive under the key is 422', async () => {
    const idem = key();
    const first = await importZip(bookArchive(), { idem });
    const again = await importZip(bookArchive(), { idem });
    expect(again.status).toBe(202);
    expect(again.body.id).toBe(first.body.id);
    expect(again.headers['idempotent-replay']).toBe('true');
    const other = await importZip(oneChapter('<p>x</p>'), { idem });
    expect(other.status).toBe(422);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    await settle(first.body.id);
    expect(await chapters().countDocuments()).toBe(1);
  });
});

describe('the request is refused before an operation exists', () => {
  it('no Idempotency-Key → 400', async () => {
    const res = await http()
      .post('/api/chapters/imports/moodle')
      .set(await auth('alice'))
      .field('mainModelId', 'm-pub')
      .attach('file', bookArchive(), 'kniha.zip');
    expect(res.status).toBe(400);
    expect(res.body.errors).toContainEqual(expect.objectContaining({ parameter: 'Idempotency-Key' }));
  });

  it('D1: the model after the file → 400 MAIN_MODEL_BEFORE_FILE; no model → 400; nothing stored', async () => {
    const after = await http()
      .post('/api/chapters/imports/moodle')
      .set(await auth('alice'))
      .set('Idempotency-Key', key())
      .attach('file', bookArchive(), 'kniha.zip')
      .field('mainModelId', 'm-pub');
    expect(after.status).toBe(400);
    expect(after.body.errors).toEqual([{ pointer: '/mainModelId', code: 'MAIN_MODEL_BEFORE_FILE' }]);
    const none = await http()
      .post('/api/chapters/imports/moodle')
      .set(await auth('alice'))
      .set('Idempotency-Key', key())
      .attach('file', bookArchive(), 'kniha.zip');
    expect(none.status).toBe(400);
    expect(await archives().countDocuments()).toBe(0);
    expect(await ops().countDocuments()).toBe(0);
  });

  it('CH-005 (first check): an unknown model → 422 MODEL_NOT_FOUND, an invalid id → 400; the archive is deleted', async () => {
    const unknown = await importZip(bookArchive(), { model: 'm-none' });
    expect(unknown.status).toBe(422);
    expect(unknown.body.errors).toEqual([{ pointer: '/mainModelId', code: 'MODEL_NOT_FOUND' }]);
    const bad = await importZip(bookArchive(), { model: '../x' });
    expect(bad.status).toBe(400);
    expect(await archives().countDocuments()).toBe(0);
  });

  it('CH-005 (second check): the model deleted meanwhile → the operation fails, no chapter', async () => {
    models.add('m-gone');
    const res = await importZip(bookArchive(), { model: 'm-gone' });
    models.delete('m-gone');
    const op = await settle(res.body.id);
    expect(op.error).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await chapters().countDocuments()).toBe(0);
    expect(await archives().countDocuments()).toBe(0);
  });

  it('#1039: a file of zero bytes → 422 with FILE_EMPTY, which the client sends again; nothing stored', async () => {
    const res = await importZip(Buffer.alloc(0));
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({
      code: 'ARCHIVE_REJECTED',
      params: { reason: 'empty', fileName: 'kniha.zip' },
      errors: [{ pointer: '/file', code: 'FILE_EMPTY' }],
    });
    expect(await archives().countDocuments()).toBe(0);
    expect(await ops().countDocuments()).toBe(0);
  });

  it('over the size limit → 413 FILE_TOO_LARGE, nothing stored', async () => {
    const res = await importZip(Buffer.alloc(MAX_BYTES + 10, 1));
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: 'FILE_TOO_LARGE', params: { maxMegabytes: 4 } });
    expect(await archives().countDocuments()).toBe(0);
  });

  it('student → 403, anonymous → 401 (matrix: chapter.import-moodle is teacher only)', async () => {
    expect((await importZip(bookArchive(), { sub: 'bart', roles: ['student'] })).status).toBe(403);
    const anon = await http()
      .post('/api/chapters/imports/moodle')
      .set('Idempotency-Key', key())
      .field('mainModelId', 'm-pub')
      .attach('file', bookArchive(), 'kniha.zip');
    expect(anon.status).toBe(401);
  });
});

describe('#696: the connection closes before the archive is read', () => {
  afterEach(() => vi.restoreAllMocks());

  const HEAD = partHead('kniha.zip', { mainModelId: 'm-pub' });
  const open = async (length: number) =>
    openMultipart(app, '/api/chapters/imports/moodle', { ...(await auth('alice')), 'Idempotency-Key': key() }, length);
  const watch = (hooks?: Parameters<typeof watchUpload>[2]) =>
    watchUpload(app.get(MoodleImportService), 'receive', hooks);
  const expectNothingStored = async () => {
    const chunks = t.db.collection(`${IMPORT_FILES_BUCKET}.chunks`);
    await expect.poll(() => chunks.countDocuments(), { timeout: ciMs(5_000) }).toBe(0);
    expect(await archives().countDocuments()).toBe(0);
    expect(await ops().countDocuments()).toBe(0);
  };

  it('after the part ended and before the store answered: the archive is deleted', async () => {
    const server = watch();
    const hold = holdWrite(`${IMPORT_FILES_BUCKET}.files`);
    const client = await open(MAX_BYTES);
    client.write(Buffer.concat([HEAD, Buffer.alloc(600 * 1024, 7), PART_END.subarray(0, PART_END.length - 4)]));
    await hold.held;
    client.destroy();
    await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
    hold.release();
    await expectNothingStored();
  });

  it('a failed delete of an archive stored too late is logged; the cleanup takes the file later', async () => {
    const server = watch();
    const hold = holdWrite(`${IMPORT_FILES_BUCKET}.files`);
    vi.spyOn(GridFSBucket.prototype, 'delete').mockRejectedValueOnce(new Error('delete failed'));
    const client = await open(MAX_BYTES);
    client.write(Buffer.concat([HEAD, Buffer.alloc(1024, 7), PART_END.subarray(0, PART_END.length - 4)]));
    await hold.held;
    client.destroy();
    await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
    hold.release();
    await expect
      .poll(() => log.lines().filter((l) => l['event.action'] === 'upload-delete-failed'), { timeout: ciMs(5_000) })
      .toHaveLength(1);
  });

  it('after the store answered and before the record is written: nothing is kept', async () => {
    const server = watch();
    const hold = holdCall(app.get(OperationsService), 'start');
    const client = await open(MAX_BYTES);
    client.write(Buffer.concat([HEAD, Buffer.alloc(600 * 1024, 7), PART_END.subarray(0, PART_END.length - 4)]));
    await hold.held;
    client.destroy();
    await over(server.request()!);
    hold.release();
    await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
    await expectNothingStored();
    expect(await t.db.collection(IMPORTS_COLLECTION).countDocuments()).toBe(0);
  });

  it('the whole body has arrived and is not yet read: the handler ends, nothing is stored', async () => {
    const server = watch({ started: stopReading });
    const body = Buffer.concat([HEAD, Buffer.alloc(1024, 7), PART_END]);
    await loseUnreadBody(await open(body.length), server, body);
    await expectNothingStored();
  });

  it('before the handler reads the body: the handler ends, nothing is stored', async () => {
    const server = watch({ before: over });
    await loseBeforeRead(await open(MAX_BYTES), server, HEAD);
    await expectNothingStored();
  });

  it('while the right to import is being decided: the handler ends, nothing is stored', async () => {
    const server = watch();
    const service = app.get(MoodleImportService) as unknown as { authorize: (...args: unknown[]) => Promise<unknown> };
    const authorize = service.authorize.bind(service);
    let asked = false;
    vi.spyOn(service, 'authorize').mockImplementation(async (...args: unknown[]) => {
      asked = true;
      await over(server.request()!);
      return authorize(...args);
    });
    const client = await open(MAX_BYTES);
    client.write(Buffer.concat([HEAD, Buffer.alloc(1024, 7)]));
    await expect.poll(() => asked, { timeout: ciMs(5_000) }).toBe(true);
    client.destroy();
    await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
    await expectNothingStored();
  });
});

describe('a multipart body that ends early', () => {
  const part = (name: string, fields: Record<string, string> = {}) =>
    `${partHead('kniha.zip', fields).toString().replace('name="file"', `name="${name}"`)}abc`;
  const send = async (body: string) =>
    sendEndingEarly(
      app,
      '/api/chapters/imports/moodle',
      { ...(await auth('alice')), 'Idempotency-Key': key() },
      Buffer.from(body),
    );

  it('a part with another name: 400 REQUIRED, and the upload ends cleanly', async () => {
    const res = await send(part('x', { mainModelId: 'm-pub' }));
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] });
    expect(res.uncaught).toEqual([]);
  });

  it('a file part without mainModelId: 400 MAIN_MODEL_BEFORE_FILE, and the upload ends cleanly', async () => {
    const res = await send(part('file'));
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({
      code: 'REQUEST_INVALID',
      errors: [{ pointer: '/mainModelId', code: 'MAIN_MODEL_BEFORE_FILE' }],
    });
    expect(res.uncaught).toEqual([]);
  });
});

describe('the parts of an import', () => {
  const END = '--lostboundary--\r\n';
  const file = (fields: Record<string, string> = {}, content = 'abc') =>
    `${partHead('parts.zip', fields).toString()}${content}\r\n`;
  const send = async (body: string) =>
    sendEndingEarly(
      app,
      '/api/chapters/imports/moodle',
      { ...(await auth('alice')), 'Idempotency-Key': key() },
      Buffer.from(body),
    );
  const refused = (pointer: string, code: string) => ({ code: 'REQUEST_INVALID', errors: [{ pointer, code }] });

  it('a second file is ignored, and a field after the file does not change where the import goes', async () => {
    const late = file({}, 'second').replace('parts.zip', 'second.zip');
    // Not sent before the file: read, it would turn the new chapter into an import into another one.
    const field = '--lostboundary\r\nContent-Disposition: form-data; name="targetChapterId"\r\n\r\nch-none\r\n';
    const res = await send(file({ mainModelId: 'm-pub', unknown: 'x' }) + field + late + END);
    expect(res.status).toBe(202);
    const stored = await t.db.collection(IMPORTS_COLLECTION).find().toArray();
    expect(stored).toMatchObject([{ fileName: 'parts.zip', mainModelId: 'm-pub', target: null }]);
    await settle((res.body as { id: string }).id);
  });

  it('a storage error that is not the database going away: 400 UPLOAD_INTERRUPTED, nothing is kept', async () => {
    const real = Collection.prototype.insertOne;
    const broken = vi.spyOn(Collection.prototype, 'insertOne').mockImplementation(function (this: Collection, ...args) {
      if (`${this.collectionName}` === `${IMPORT_FILES_BUCKET}.chunks`)
        return Promise.reject(new Error('insert failed'));
      return real.apply(this, args);
    });
    try {
      const res = await send(file({ mainModelId: 'm-pub' }) + END);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject(refused('/file', 'UPLOAD_INTERRUPTED'));
      expect(res.uncaught).toEqual([]);
    } finally {
      broken.mockRestore();
    }
    expect(await archives().countDocuments()).toBe(0);
  });

  it.each([
    ['no part', END, refused('/mainModelId', 'REQUIRED')],
    [
      'a field over 128 bytes',
      file({ mainModelId: 'm'.repeat(200) }) + END,
      refused('/mainModelId', 'MAIN_MODEL_BEFORE_FILE'),
    ],
    ['another boundary', '--other\r\nabc\r\n--other--\r\n', refused('/file', 'MULTIPART_INVALID')],
    ['a body cut inside the file', file({ mainModelId: 'm-pub' }), refused('/file', 'MULTIPART_INVALID')],
  ])('%s is refused and nothing is kept', async (_, body, problem) => {
    const res = await send(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject(problem);
    expect(res.uncaught).toEqual([]);
    const chunks = t.db.collection(`${IMPORT_FILES_BUCKET}.chunks`);
    await expect.poll(() => chunks.countDocuments(), { timeout: ciMs(5_000) }).toBe(0);
    expect(await archives().countDocuments()).toBe(0);
    expect(await ops().countDocuments()).toBe(0);
  });
});

describe('a dependency is down (#723)', () => {
  it('the database fails while the archive is stored: 503 to send again, not an interrupted upload', async () => {
    const down = loseDatabaseOnInsert(`${IMPORT_FILES_BUCKET}.chunks`);
    try {
      const res = await importZip(oneChapter('<p>x</p>'));
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
      expect(res.headers['retry-after']).toBe('5');
    } finally {
      down.mockRestore();
    }
    expect(await archives().countDocuments()).toBe(0);
    expect(await ops().countDocuments()).toBe(0);
  });

  it('antivirus down: the operation says the check takes longer than usual', async () => {
    scanner.mode = 'unavailable';
    const res = await importZip(oneChapter('<p>x</p>'));
    await expect
      .poll(async () => (await t.db.collection(OPERATIONS_COLLECTION).findOne({ _id: res.body.id }))?.['progress'], {
        timeout: 5_000,
      })
      .toEqual({ percent: 5, step: 'VIRUS_SCAN_DELAYED' });
  });
});

describe('#928: a book without titles is named after its file', () => {
  it('keeps the accents, in one Unicode form', async () => {
    const name = 'P\u0159\u00ed\u010dn\u00fd \u0159ez';
    const zip = buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({ title: null, items: [{ ref: 'r1', title: '' }], resources: [{ id: 'r1', href: 'p.html' }] }),
      },
      { name: 'p.html', data: '<p>Text</p>' },
    ]);
    const res = await importZip(zip, { fileName: `${name.normalize('NFD')}.zip` });
    expect(res.status).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    expect((await chapters().findOne({ _id: op.resource!.id }))?.name).toBe(name);
  });

  it('a long name is cut between characters, and invisible characters are left out', async () => {
    const zip = buildZip([
      {
        name: 'imsmanifest.xml',
        data: manifest({ title: null, items: [{ ref: 'r1', title: '' }], resources: [{ id: 'r1', href: 'p.html' }] }),
      },
      { name: 'p.html', data: '<p>Text</p>' },
    ]);
    const long = `\u200b${'a'.repeat(195)}\u{1f600}\u{1f600}\u{1f600}\u{1f600}.zip`;
    const idem = key();
    const res = await importZip(zip, { fileName: long, idem });
    expect(res.status).toBe(202);
    expect((await importZip(zip, { fileName: long, idem })).body.id).toBe(res.body.id);
    const op = await settle(res.body.id);
    expect((await chapters().findOne({ _id: op.resource!.id }))?.name).toBe(`${'a'.repeat(195)}\u{1f600}`);
  });
});

describe('#115 through the API: the operation fails, no chapter, the archive is deleted', () => {
  const expectRejected = async (zip: Buffer, reason: string) => {
    const res = await importZip(zip);
    expect(res.status).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'ARCHIVE_REJECTED', params: { reason, fileName: 'kniha.zip' } });
    expect(await chapters().countDocuments()).toBe(0);
    expect(await archives().countDocuments()).toBe(0);
    return op;
  };

  it('a 42.zip-style bomb → ARCHIVE_REJECTED tooLarge', async () => {
    await expectRejected(oneChapter(Buffer.alloc(64 * 1024 * 1024)), 'tooLarge');
  });
  it('../../etc/passwd → ARCHIVE_REJECTED unsafePath', async () => {
    await expectRejected(oneChapter('<p>x</p>', [{ name: '../../etc/passwd', data: 'root:x:0:0' }]), 'unsafePath');
  });
  it('10,000 files → ARCHIVE_REJECTED tooManyFiles', async () => {
    const many = Array.from({ length: 10_000 }, (_, i): FixtureEntry => ({ name: `f/${i}`, data: '', method: 0 }));
    await expectRejected(oneChapter('<p>x</p>', many), 'tooManyFiles');
  });
  it('no manifest → ARCHIVE_REJECTED notMoodleExport (CH-024)', async () => {
    await expectRejected(buildZip([{ name: 'a.html', data: '<p>x</p>' }]), 'notMoodleExport');
  });
  it('the audit records the refusal with the archive hash, the log names the reason', async () => {
    const op = await expectRejected(oneChapter('<p>x</p>', [{ name: '/etc/passwd', data: 'x' }]), 'unsafePath');
    const audit = log.lines().find((l) => l['event.action'] === 'import' && l['event.outcome'] === 'failure');
    expect(audit).toMatchObject({ 'mish.reason': 'ARCHIVE_REJECTED', 'user.id': 'alice' });
    expect(audit?.['file.hash.sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(op.resource?.type).toBe('chapter');
  });

  it('malware (scanner verdict infected) → failed MALWARE_DETECTED, the signature only in the audit', async () => {
    scanner.mode = 'infected';
    const res = await importZip(bookArchive());
    const op = await settle(res.body.id);
    expect(op.error).toMatchObject({ code: 'MALWARE_DETECTED', params: { fileName: 'kniha.zip' } });
    expect(JSON.stringify(op.error)).not.toContain('Eicar');
    expect(await chapters().countDocuments()).toBe(0);
    expect(await archives().countDocuments()).toBe(0);
    const audit = log
      .lines()
      .find((l) => l['event.action'] === 'virus-scan' && l['mish.entity.type'] === 'chapter-import');
    expect(audit).toMatchObject({
      'mish.reason': 'MALWARE_DETECTED',
      'mish.malware.signature': 'Eicar-Test-Signature',
    });
  });

  it('over clamd scan limits (AlertExceedsMax) → ARCHIVE_REJECTED tooLarge', async () => {
    scanner.mode = 'size-limit';
    const op = await settle((await importZip(bookArchive())).body.id);
    expect(op.error).toMatchObject({ code: 'ARCHIVE_REJECTED', params: { reason: 'tooLarge' } });
  });
});

describe('F6: the conversion has its own deadline and is never retried (DEVCR-M2-11 MAJOR-2, MINOR-1)', () => {
  it('past the deadline → failed ARCHIVE_REJECTED tooComplex after ONE attempt, no chapter, archive deleted', async () => {
    const options = app.get<ImportOptions>(IMPORT_OPTIONS);
    const before = options.MOODLE_IMPORT_CONVERT_MS;
    (options as { MOODLE_IMPORT_CONVERT_MS: number }).MOODLE_IMPORT_CONVERT_MS = 1;
    try {
      const items = Array.from({ length: 30 }, (_, i) => ({ ref: `r${i}`, title: `S${i}` }));
      const zip = buildZip([
        {
          name: 'imsmanifest.xml',
          data: manifest({ items, resources: items.map((it, i) => ({ id: it.ref, href: `p${i}.html` })) }),
        },
        ...items.map((_, i): FixtureEntry => ({ name: `p${i}.html`, data: `<p>${'text '.repeat(2000)}</p>` })),
      ]);
      const res = await importZip(zip);
      const op = await settle(res.body.id);
      expect(op.error).toMatchObject({ code: 'ARCHIVE_REJECTED', params: { reason: 'tooComplex' } });
      const job = await t.db.collection(JOBS_COLLECTION).findOne({ kind: 'operation:chapter-import-moodle' });
      expect(job?.['attempts']).toBe(1);
      expect(await chapters().countDocuments()).toBe(0);
      expect(await archives().countDocuments()).toBe(0);
    } finally {
      (options as { MOODLE_IMPORT_CONVERT_MS: number }).MOODLE_IMPORT_CONVERT_MS = before;
    }
  });
});

describe('save path: no other SVG than the whitelisted one can be stored (D2)', () => {
  it('createChapter with a hostile SVG image → 422 CONTENT_INVALID image-unsafe-svg', async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="1"/></svg>';
    const url = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
    const res = await http()
      .post('/api/chapters')
      .set(await auth('alice'))
      .send({
        name: 'SVG',
        mainModelId: 'm-pub',
        content: {
          blocks: [
            { id: 'p', type: 'paragraph', data: { text: 'x' } },
            { id: 'i', type: 'image', data: { file: { url }, alt: 'a', caption: '' } },
          ],
        },
      });
    expect(res.status).toBe(422);
    expect(res.body.errors).toContainEqual(
      expect.objectContaining({ pointer: '/content/blocks/1/data/file/url', params: { reason: 'image-unsafe-svg' } }),
    );
  });
});

describe('an import no attempt will finish (#522)', () => {
  const jobs = () => t.db.collection<{ kind: string; state: string; attempts: number }>(JOBS_COLLECTION);
  afterEach(() => vi.restoreAllMocks());

  it('attempts used up by lost leases: the operation fails and the archive is deleted', async () => {
    scanner.mode = 'unavailable';
    const res = await importZip(bookArchive());
    const waiting = { kind: 'operation:chapter-import-moodle', state: 'queued', attempts: 1 };
    await expect.poll(async () => await jobs().countDocuments(waiting)).toBe(1);
    // Its own ten attempts are used up here, besides the one that waited for the antivirus.
    await jobs().updateOne(waiting, {
      $set: { state: 'running', attempts: 11, leaseOwner: 'dead-worker', leaseUntil: new Date(0) },
    });
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(await archives().countDocuments()).toBe(0);
    expect((await t.db.collection<ImportDocument>(IMPORTS_COLLECTION).findOne({}))?.state).toBe('done');
    expect(await chapters().countDocuments()).toBe(0);
  });

  it('attempts whose final write never gets through write no chapter', async () => {
    failFinalWrite(app.get(OperationsService), Infinity);
    fastRetries();
    const res = await importZip(bookArchive());
    const op = await settle(res.body.id, ciMs(60_000));
    expect(op.error).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(await chapters().countDocuments()).toBe(0);
    expect(await archives().countDocuments()).toBe(0);
  }, 120_000);
});

/** The import kind retries at once (its real backoff starts at 5 s); undone after each test. */
let restoreBackoff: (() => void) | undefined;
function fastRetries() {
  const kinds = (app.get(QueueWorker) as unknown as { kinds: Map<string, { backoffBaseMs: number }> }).kinds;
  const registration = kinds.get('operation:chapter-import-moodle')!;
  const { backoffBaseMs } = registration;
  registration.backoffBaseMs = 1;
  restoreBackoff = () => (registration.backoffBaseMs = backoffBaseMs);
}

describe('a repeated import job ends as the first run would have (#566)', () => {
  beforeEach(fastRetries);
  afterEach(async () => {
    await app.get(QueueWorker).idle();
    restoreBackoff?.();
    vi.restoreAllMocks();
  });
  const attemptsOf = async (id: string) =>
    (await t.db.collection<{ _id: string; attempts: number }>(JOBS_COLLECTION).findOne({ _id: id }))?.attempts;

  it('the process ends on the last attempt before the archive is deleted: the dead job deletes it', async () => {
    const kinds = (app.get(QueueWorker) as unknown as { kinds: Map<string, { concurrency: number }> }).kinds;
    const registration = kinds.get('operation:chapter-import-moodle')!;
    const { concurrency } = registration;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const service = app.get(MoodleImportService) as unknown as { finish(...args: unknown[]): Promise<void> };
    // The first attempt never gets to delete; its lease then runs out, as after a kill.
    const remove = vi.spyOn(service, 'finish').mockImplementationOnce(() => gate);
    registration.concurrency = 2;
    try {
      const res = await importZip(bookArchive());
      await expect.poll(() => remove.mock.calls.length, { timeout: ciMs(15_000) }).toBe(1);
      const before = (await ops().findOne({ _id: res.body.id }))!;
      expect(before.state).toBe('succeeded');
      expect(await archives().countDocuments()).toBe(1);
      const jobs = t.db.collection<{ _id: string; state: string }>(JOBS_COLLECTION);
      await jobs.updateOne(
        { _id: res.body.id },
        { $set: { attempts: 10, leaseOwner: 'dead-worker', leaseUntil: new Date(Date.now() - 1) } },
      );
      await expect.poll(() => archives().countDocuments()).toBe(0);
      expect((await jobs.findOne({ _id: res.body.id }))?.state).toBe('dead');
      expect(await ops().findOne({ _id: res.body.id })).toEqual(before);
      expect(await chapters().countDocuments()).toBe(1);
    } finally {
      release();
      await app.get(QueueWorker).idle();
      registration.concurrency = concurrency;
    }
  });

  it('the final write fails once: succeeded, one chapter at version 1, the archive deleted', async () => {
    failFinalWrite(app.get(OperationsService));
    const res = await importZip(bookArchive());
    const op = await settle(res.body.id);
    expect(op.error).toBeNull();
    expect(op.state).toBe('succeeded');
    expect(op.result).toMatchObject({ chapterId: op.resource!.id, mode: 'new', subchapters: 2 });
    expect(await attemptsOf(res.body.id)).toBe(2);
    expect((await chapters().find().toArray()).map((c) => [c._id, c.version])).toEqual([[op.resource!.id, 1]]);
    expect(await t.db.collection(OUTBOX_COLLECTION).countDocuments({ 'envelope.type': 'ChapterCreated' })).toBe(1);
    expect(await archives().countDocuments()).toBe(0);
  });

  it('a refused archive keeps its reason when the final write fails once', async () => {
    failFinalWrite(app.get(OperationsService));
    const res = await importZip(buildZip([{ name: 'a.html', data: '<p>x</p>' }]));
    const op = await settle(res.body.id);
    expect(op.error).toMatchObject({ code: 'ARCHIVE_REJECTED', params: { reason: 'notMoodleExport' } });
    expect(await attemptsOf(res.body.id)).toBe(2);
    expect(await chapters().countDocuments()).toBe(0);
    expect(await archives().countDocuments()).toBe(0);
  });

  it.each([
    ['a written chapter', () => bookArchive(), 'succeeded'],
    ['a refused archive', () => buildZip([{ name: 'a.html', data: '<p>x</p>' }]), 'failed'],
  ])('%s, the archive not deleted: the repeated job only deletes it', async (_, zip, state) => {
    const service = app.get(MoodleImportService) as unknown as { finish(...args: unknown[]): Promise<void> };
    vi.spyOn(service, 'finish').mockRejectedValueOnce(new Error('the process ends here'));
    const res = await importZip(zip());
    const before = await settle(res.body.id);
    expect(before.state).toBe(state);
    await expect.poll(() => archives().countDocuments()).toBe(0);
    await app.get(QueueWorker).idle();
    expect(await attemptsOf(res.body.id)).toBe(2);
    expect(await ops().findOne({ _id: res.body.id })).toEqual(before);
    expect(await chapters().countDocuments()).toBe(state === 'succeeded' ? 1 : 0);
  });
});

describe('cleanup of archives (AS-06)', () => {
  it('removes archives of finished imports, archives without a record and old records; keeps running ones', async () => {
    const db = t.db;
    const store = (id: ObjectId) =>
      new Promise<void>((resolve, reject) =>
        importBucket(db)
          .openUploadStreamWithId(id, 'a.zip')
          .on('finish', () => resolve())
          .on('error', reject)
          .end(Buffer.from('zip')),
      );
    const operations = app.get(OperationsService);
    const orphan = new ObjectId();
    const finished = new ObjectId();
    await store(orphan);
    await store(finished);
    const op = await operations.startFinished(undefined, { kind: 'chapter-import-moodle', initiatorId: 'alice' });
    await db.collection<ImportDocument>(IMPORTS_COLLECTION).insertOne({
      _id: finished,
      ownerId: 'alice',
      key: 'k-old-abcdef',
      fileName: 'a.zip',
      size: 3,
      sha256: 'x',
      mainModelId: 'm-pub',
      operationId: op.id,
      chapterId: 'c1',
      state: 'stored',
      created: new Date(Date.now() - 7 * 3600_000),
    });
    await db
      .collection(`${IMPORT_FILES_BUCKET}.files`)
      .updateMany({}, { $set: { uploadDate: new Date(Date.now() - 7 * 3600_000) } });
    const later = () => new Date(Date.now() + 25 * 3600_000);
    const task = importCleanupTask(operations, later);
    await task.run({ db, signal: new AbortController().signal } as Parameters<typeof task.run>[0]);
    expect(await archives().countDocuments()).toBe(0);
    expect(await db.collection(IMPORTS_COLLECTION).countDocuments()).toBe(0);
    expect(app.get(CleanupRegistry)).toBeDefined();
  });
});

describe('an import whose commit is not answered keeps its archive (#737)', () => {
  it('the import goes on to its chapter, and the repeat returns the same operation', async () => {
    const records = () => t.db.collection(IMPORTS_COLLECTION);
    const commit = loseCommitAnswer(
      app.get<MongoClient>(KIT_MONGO),
      async () => (await records().countDocuments()) > 0,
    );
    try {
      const archive = oneChapter('<p>Text</p>');
      const lost = await importZip(archive, { idem: 'lost-commit-import' });
      expect(commit.lost()).toBe(true);
      expect(lost.status).toBe(503);
      const again = await importZip(archive, { idem: 'lost-commit-import' });
      expect(again.status).toBe(202);
      expect((await settle(again.body.id)).state).toBe('succeeded');
      expect(await chapters().countDocuments()).toBe(1);
    } finally {
      commit.restore();
    }
  });
});

describe('the chapter writes of a job go through its worker', () => {
  const input = {
    name: 'Kniha',
    description: null,
    content: { blocks: [{ id: 'p', type: 'paragraph' as const, data: { text: 'Text' } }] },
    mainModelId: 'm-pub',
  };
  const id = new ObjectId().toHexString();
  const worker = (over: Partial<ImportWorker> = {}): ImportWorker => ({
    client: t.client,
    db: t.db,
    fence: async () => undefined,
    succeed: async () => undefined,
    ...over,
  });
  const create = (w: ImportWorker) =>
    app.get(ChaptersService).createImported(input, { id, ownerId: 'alice', worker: w });
  const update = (w: ImportWorker) =>
    app.get(ChaptersService).updateImported({ id, version: 1, actorId: 'alice', worker: w, check: () => null }, () => ({
      ...input,
      name: 'Kniha 2',
    }));

  it('a lost lease: neither a new chapter nor a save into one is written', async () => {
    const lost = worker({ fence: () => Promise.reject(new Error('lease lost')) });
    await expect(create(lost)).rejects.toThrow('lease lost');
    expect(await chapters().countDocuments()).toBe(0);
    expect((await create(worker())).ok).toBe(true);
    await expect(update(lost)).rejects.toThrow('lease lost');
    expect((await chapters().findOne({ _id: id }))?.version).toBe(1);
  });

  it('the events go to the outbox of the worker’s database, with the chapter', async () => {
    // A database of its own, so the two outboxes can be told apart.
    const db = t.client.db(`${t.db.databaseName}_job`);
    try {
      expect((await create(worker({ db }))).ok).toBe(true);
      expect((await update(worker({ db }))).ok).toBe(true);
      const sent = await db.collection<{ envelope: { type: string } }>(OUTBOX_COLLECTION).find().toArray();
      expect(sent.map((e) => e.envelope.type).sort()).toEqual([
        'ChapterCreated',
        'ChapterModelsChanged',
        'ChapterModelsChanged',
        'ChapterUpdated',
      ]);
      expect(await t.db.collection(OUTBOX_COLLECTION).countDocuments()).toBe(0);
    } finally {
      await db.dropDatabase();
    }
  });
});
