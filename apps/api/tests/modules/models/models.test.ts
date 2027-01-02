import 'reflect-metadata';
import { loseCommitAnswer, repeatAfterLostCommit } from '../../lost-commit';
import fs from 'node:fs';
import { deflateSync } from 'node:zlib';
import http_ from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { Binary, Collection, ObjectId, type GridFSFile, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  backoffMs,
  cellCases,
  DomainEventPublisher,
  type EventInput,
  JobQueue,
  JOBS_COLLECTION,
  KIT_MONGO,
  loadMatrix,
  OUTBOX_COLLECTION,
  QueueWorker,
  ServiceKitModule,
  type CellCase,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import type { InputFileDesc } from '@mish/model-files';
import { captureLogger, ciMs, cpuMsOf, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import {
  OperationsModule,
  OperationsService,
  type OperationResource,
  type OperationState,
} from '../../../src/modules/operations';
import { UsersPublicApi } from '../../../src/modules/users';
import {
  orphanCleanupTask,
  PREVIOUS_TREE_GRACE_MS,
  PreviousTreesCleanup,
  previousTreesCleanup,
  type PreviousTreesJob,
} from '../../../src/modules/models/cleanup';
import type * as FileStore from '../../../src/modules/models/file-store';
import { deleteFiles, readAll, storeStream } from '../../../src/modules/models/file-store';
import {
  FILES_BUCKET,
  MODELS_COLLECTION,
  UPLOADS_COLLECTION,
  USAGE_COLLECTION,
  type ModelDocument,
  type UploadDocument,
  type UsageDocument,
} from '../../../src/modules/models/model';
import { contentDisposition } from '../../../src/modules/models/model-file-access';
import { ModelProcessor } from '../../../src/modules/models/model-processor';
import { ModelsService } from '../../../src/modules/models/models.service';
import { ModelConversion } from '../../../src/modules/models/processing/convert/conversion';
import {
  MODELS_OPTIONS,
  modelsOptionsSchema,
  OwnerDirectory,
  VIRUS_SCANNER,
} from '../../../src/modules/models/options';
import {
  AttemptSnapshotFiles,
  ModelChapterAreaLinks,
  ModelQuizQuestions,
  ModelsModule,
  ModelAreaNames,
  ModelsPublicApi,
  type ChapterAreaLinkLoss,
  type ModelAreas,
  type ModelQuizUse,
  type SnapshotTransaction,
} from '../../../src/modules/models/index';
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
} from '../../shared/lost-connection';
import { leaveDownload, stalledDownload } from '../../shared/download.fixture';
import { failFinalWrite } from '../../shared/final-write';
import { loseDatabaseOnInsert } from '../../shared/database-down';
import { PICTURES_COLLECTION, type ModelPictureDocument } from '../../../src/modules/models/pictures/picture';
import { makePng } from '../chapters/images/images.fixture';
import { uploadDeadlineMs, UploadsService } from '../../../src/modules/models/uploads.service';
import { UsageConsumer } from '../../../src/modules/models/usage.consumer';
import { afterNextRead } from '../../shared/write-races';
import {
  AUTHORS,
  AUTHORS_ASCENDING,
  EMPTY_AFTER_FOLDING,
  HITS,
  MISSES,
  SEARCHED_NAME,
} from '../../shared/name-queries';
import { normalizeSearchText } from '@mish/content';

// The models module end to end on a Testcontainers Mongo replica set (M2-4): uploads by files with file-check (R30,
// R31), models from checked uploads with model-processing (MOD-002, FILE-010), drafts and publication (#46, D7),
// versions (MOD-018, R36), the usage projection and the conditional delete (R27, MOD-010, W7-B), downloads (FILE-019),
// every matrix cell, the contract shapes, the public API for `chapters` and the orphan cleanup (AS-06). Real clamd:
// models-clamd.test.ts.

vi.setConfig({ testTimeout: 30_000 });
// MOD-019 (#497): the impact preview's reads of whole uploads are counted; the real read still runs.
vi.mock('../../../src/modules/models/file-store', async (importOriginal) => {
  const actual = await importOriginal<typeof FileStore>();
  return { ...actual, readAll: vi.fn(actual.readAll) };
});

// The `operations` module's collection, read here only to wait for and inspect operations (as the HTTP detail would).
const OPERATIONS_COLLECTION = 'operations';
interface OperationDocument {
  _id: string;
  kind: string;
  state: OperationState;
  resource: OperationResource | null;
  result?: unknown;
  error: { code: string; params?: Record<string, unknown>; errors?: { code: string }[] } | null;
}

// ---------------------------------------------------------------------------------------------------------------- setup

const repoRoot = path.resolve(__dirname, '../../../../..');
const matrix = loadMatrix();

class FakeScanner implements VirusScanner {
  mode: 'clean' | 'infected' | 'unavailable' = 'clean';
  scans = 0;
  async scan(content: Readable | Buffer): Promise<ScanVerdict> {
    this.scans++;
    if (!Buffer.isBuffer(content)) for await (const _ of content); // read it all, like clamd
    if (this.mode === 'infected') return { verdict: 'infected', signature: 'Eicar-Test-Signature' };
    if (this.mode === 'unavailable') return { verdict: 'error', reason: 'unavailable', detail: 'connect ECONNREFUSED' };
    return { verdict: 'clean' };
  }
}

class FakeOwners extends OwnerDirectory {
  teachers = new Set<string>(['dana-sub']);
  override async isTeacher(sub: string): Promise<boolean> {
    return this.teachers.has(sub);
  }
}

/** The ports of `quizzes`, `chapters` and `assessment` (ports.ts), as fakes the tests fill (V11-9). */
class FakeSnapshots extends AttemptSnapshotFiles {
  /** `${sub} ${modelId} ${fileId}` an attempt or result of sub names. */
  readonly files = new Set<string>();
  readonly calls: string[] = [];
  override async hasSnapshotFile(sub: string, modelId: string, fileId: string): Promise<boolean> {
    this.calls.push(`${sub} ${modelId} ${fileId}`);
    return this.files.has(`${sub} ${modelId} ${fileId}`);
  }
  /** anySnapshotFile calls: model, files, and whether inside a transaction (MOD-026, MOD-027). */
  readonly anyCalls: { modelId: string; fileIds: string[]; inTransaction: boolean }[] = [];
  /** Overrides the answer of anySnapshotFile (a reference that appears between two calls). */
  answer: ((call: { modelId: string; fileIds: string[]; inTransaction: boolean }) => boolean) | null = null;
  override async anySnapshotFile(modelId: string, fileIds: readonly string[], tx?: SnapshotTransaction) {
    const call = { modelId, fileIds: [...fileIds], inTransaction: tx?.session.inTransaction() === true };
    this.anyCalls.push(call);
    if (this.answer !== null) return this.answer(call);
    return [...this.files].some((f) => fileIds.some((id) => f.endsWith(` ${modelId} ${id}`)));
  }
}
class FakeQuizQuestions extends ModelQuizQuestions {
  readonly uses = new Map<string, ModelQuizUse[]>();
  override async textureQuestionsUsing(modelId: string): Promise<readonly ModelQuizUse[]> {
    return this.uses.get(modelId) ?? [];
  }
}
class FakeChapterLinks extends ModelChapterAreaLinks {
  readonly seen: { modelId: string; before: ModelAreas; after: ModelAreas }[] = [];
  losses: ChapterAreaLinkLoss[] = [];
  override async areaLinksLost(modelId: string, before: ModelAreas, after: ModelAreas) {
    this.seen.push({ modelId, before, after });
    return this.losses;
  }
}
const snapshots = new FakeSnapshots();
const quizQuestions = new FakeQuizQuestions();
const chapterLinks = new FakeChapterLinks();
@Global()
@Module({
  providers: [
    { provide: AttemptSnapshotFiles, useValue: snapshots },
    { provide: ModelQuizQuestions, useValue: quizQuestions },
    { provide: ModelChapterAreaLinks, useValue: chapterLinks },
  ],
  exports: [AttemptSnapshotFiles, ModelQuizQuestions, ModelChapterAreaLinks],
})
class FakePortsModule {}

// Small limit in this file (above the 1 MiB CSV limit, K2); the 150 MB edge is in models-clamd.test.ts.
const MAX_BYTES = 6 * 1024 * 1024;
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
const scanner = new FakeScanner();
const owners = new FakeOwners();
const log = captureLogger();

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
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      OperationsModule,
      FakePortsModule,
      ModelsModule,
    ],
  })
    .overrideProvider(MODELS_OPTIONS)
    .useValue(modelsOptionsSchema.parse({ MODEL_UPLOAD_MAX_BYTES: String(MAX_BYTES) }))
    .overrideProvider(VIRUS_SCANNER)
    .useValue(scanner)
    .overrideProvider(OwnerDirectory)
    .useValue(owners)
    .compile();
  // The production app settings (body limits, prefix): DEVCR-M2-4 MINOR-1 tests the JSON limit through them.
  app = configureApp(ref.createNestApplication({ logger: false }));
  await app.listen(0, '127.0.0.1');
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  scanner.mode = 'clean';
  snapshots.files.clear();
  snapshots.calls.length = 0;
  snapshots.anyCalls.length = 0;
  snapshots.answer = null;
  quizQuestions.uses.clear();
  chapterLinks.seen.length = 0;
  chapterLinks.losses = [];
  for (const c of [
    MODELS_COLLECTION,
    UPLOADS_COLLECTION,
    USAGE_COLLECTION,
    OPERATIONS_COLLECTION,
    JOBS_COLLECTION,
    OUTBOX_COLLECTION,
    'kit_idempotency',
    `${FILES_BUCKET}.files`,
    `${FILES_BUCKET}.chunks`,
  ])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[] = ['teacher']) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
let keyN = 0;
const key = () => `test-key-${++keyN}-abcdef`;
const models = () => t.db.collection<ModelDocument>(MODELS_COLLECTION);
const uploads = () => t.db.collection<UploadDocument>(UPLOADS_COLLECTION);
const ops = () => t.db.collection<OperationDocument>(OPERATIONS_COLLECTION);
const gridFiles = () => t.db.collection<GridFSFile>(`${FILES_BUCKET}.files`);
const outboxDocs = () =>
  t.db.collection<{ envelope: { type: string; data: Record<string, unknown> }; status: string }>(OUTBOX_COLLECTION);
/** The events in the outbox as `{ type, data }`, filtered like a collection. */
const outbox = () => ({
  findOne: async (q: { type: string }) => (await outboxDocs().findOne({ 'envelope.type': q.type }))?.envelope ?? null,
  countDocuments: (q: { type?: string; status?: string }) =>
    outboxDocs().countDocuments({
      ...(q.type === undefined ? {} : { 'envelope.type': q.type }),
      ...(q.status === undefined ? {} : { status: q.status }),
    }),
});
const appClient = () => app.get<MongoClient>(KIT_MONGO);

// ------------------------------------------------------------------------------------------------------------ fixtures

function glb(size = 64): Buffer {
  const b = Buffer.alloc(size);
  b.write('glTF', 0, 'latin1');
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(size, 8);
  return b;
}
/** A GLB of nothing but its JSON chunk; `declared` lets the header lie about the chunk's length. */
function gltf(json: string | Record<string, unknown>, declared?: number): Buffer {
  const text = typeof json === 'string' ? json : JSON.stringify(json);
  const chunk = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4, ' '));
  const b = Buffer.concat([glb(20), chunk]);
  b.writeUInt32LE(b.length, 8);
  b.writeUInt32LE(declared ?? chunk.length, 12);
  b.writeUInt32LE(0x4e4f534a, 16);
  return b;
}
const requiring = (...names: string[]) => ({
  ...DRAWABLE,
  extensionsUsed: names,
  extensionsRequired: names,
});
/** A JPEG as far as its structure goes: a frame, a scan of `fill` bytes and the end marker. */
const jpeg = (fill = 1) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
    Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]),
    Buffer.alloc(40, fill),
    Buffer.from([0xff, 0xd9]),
  ]);
/** The JSON of a GLB with one mesh to draw. */
const DRAWABLE = {
  asset: { version: '2.0' },
  scenes: [{ nodes: [0] }],
  nodes: [{ mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
  accessors: [{ componentType: 5126, count: 3, type: 'VEC3' }],
};
/** A PNG of 2 × 3 grey pixels; `raw` is what its data unpacks to (9 bytes in a sound one). */
const png = (raw = 9, data?: Buffer) => {
  const chunk = (type: string, content: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(content.length, 0);
    head.write(type, 4, 'latin1');
    return Buffer.concat([head, content, Buffer.alloc(4)]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 3, 8, 0, 0, 0, 0])),
    chunk('IDAT', data ?? deflateSync(Buffer.alloc(raw))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};
const FILES = {
  'organ.glb': glb(),
  'main.jpg': jpeg(1),
  'detail.jpg': jpeg(2),
  'detail.csv': Buffer.from('#AABBCC;Lalok\n#00ff00;Krk\n'),
  'femur.obj': Buffer.from('mtllib femur.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nf 1/1 2/1 3/1\n'),
} as const;

/** POST /models/uploads with one file. */
async function upload(sub: string, fileName: string, content: Buffer, idem = key(), roles = ['teacher']) {
  return http()
    .post('/api/models/uploads')
    .set(await auth(sub, roles))
    .set('Idempotency-Key', idem)
    .attach('file', content, fileName);
}

async function settle(operationId: string, timeout = ciMs(10_000)): Promise<OperationDocument> {
  await expect
    .poll(async () => (await ops().findOne({ _id: operationId }))?.state, { timeout })
    .toMatch(/succeeded|failed|cancelled/);
  // The clean-up of an operation runs after its final state: wait for the attempt to end, too, as long as for the state
  // (expect.poll's own 1 s is too short for a busy machine, #873).
  await expect
    .poll(
      async () =>
        (await t.db.collection<{ _id: string; state: string }>(JOBS_COLLECTION).findOne({ _id: operationId }))?.state,
      { timeout },
    )
    .not.toBe('running');
  return (await ops().findOne({ _id: operationId }))!;
}

/** Uploads and waits for file-check; returns the uploadId. */
async function cleanUpload(sub: string, fileName: keyof typeof FILES | string, content?: Buffer): Promise<string> {
  const res = await upload(sub, fileName, content ?? FILES[fileName as keyof typeof FILES]);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const op = await settle(res.body.id);
  expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
  return (op.result as { uploadId: string }).uploadId;
}

/** A full model: organ.glb → [main.jpg (MAIN), detail.jpg (OTHER) → detail.csv]. */
async function createModel(sub = 'alice-sub', name = 'Lebka', extra: Record<string, unknown> = {}) {
  const [m, main, detail, csv] = [
    await cleanUpload(sub, 'organ.glb'),
    await cleanUpload(sub, 'main.jpg'),
    await cleanUpload(sub, 'detail.jpg'),
    await cleanUpload(sub, 'detail.csv'),
  ];
  const res = await http()
    .post('/api/models')
    .set(await auth(sub))
    .set('Idempotency-Key', key())
    .send({
      name,
      files: {
        uploadId: m,
        fileSenseType: 'MODEL',
        relatedFiles: [
          { uploadId: main, fileSenseType: 'MAIN_TEXTURE' },
          {
            uploadId: detail,
            fileSenseType: 'OTHER_TEXTURE',
            relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }],
          },
        ],
      },
      ...extra,
    });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const op = await settle(res.body.id);
  expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
  const id = op.resource!.id;
  return { id, doc: (await models().findOne({ _id: new ObjectId(id) }))!, uploads: { m, main, detail, csv } };
}

/** A model document written directly (matrix cases, projection tests): ready, with one stored file. */
async function seedModel(overrides: Partial<ModelDocument> = {}): Promise<ModelDocument> {
  const stored = await storeStream(t.db, Readable.from([glb()]), { ownerId: 'x', fileName: 'organ.glb' }, MAX_BYTES);
  const fileId = stored.id.toHexString();
  await uploads().insertOne({
    _id: stored.id,
    ownerId: overrides.ownerId ?? 'alice-sub',
    key: `seed-${fileId}`,
    fileName: 'organ.glb',
    size: stored.size,
    sha256: stored.sha256,
    fileType: 'glb',
    state: 'clean',
    operationId: 'seed',
    created: new Date(),
    expiresAt: new Date(Date.now() + 3600_000),
    modelId: null,
  });
  const id = new ObjectId();
  await uploads().updateOne({ _id: stored.id }, { $set: { modelId: id.toHexString() } });
  const now = new Date();
  const doc: ModelDocument = {
    _id: id,
    name: 'Seed',
    nameKey: 'seed',
    description: null,
    studentDescription: null,
    state: 'draft',
    processingState: 'ready',
    processingOperationId: null,
    creatorId: 'alice-sub',
    creatorName: null,
    creatorNameKey: '',
    ownerId: 'alice-sub',
    created: now,
    updated: now,
    version: 1,
    files: { id: fileId, name: 'organ.glb', senseType: 'MODEL', relatedFiles: [] },
    fileIds: [fileId],
    mainTexture: null,
    otherTextures: [],
    hasTextures: false,
    pending: null,
    usage: { chapters: [] },
    ...(overrides.creatorName ? { creatorNameKey: normalizeSearchText(overrides.creatorName) } : {}),
    ...overrides,
  };
  if (overrides.name !== undefined && overrides.nameKey === undefined)
    doc.nameKey = normalizeSearchText(overrides.name);
  await models().insertOne(doc);
  return doc;
}

/** Publishes a chapter event into the outbox, as `chapters` does (docs/events.md); the relay delivers it. */
async function chapterEvent(type: 'ChapterModelsChanged' | 'ChapterDeleted', data: Record<string, unknown>) {
  const publisher = app.get(DomainEventPublisher);
  const session = appClient().startSession();
  try {
    await session.withTransaction(() =>
      publisher.publish(session, {
        type,
        version: 1,
        aggregate: { type: 'chapter', id: String(data['chapterId']) },
        data,
      } as EventInput),
    );
  } finally {
    await session.endSession();
  }
}
const usageOf = async (id: ObjectId) => (await models().findOne({ _id: id }))?.usage.chapters ?? [];

// ------------------------------------------------------------------------------------------------------ contract (ajv)

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'model.yaml']) {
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
const OPERATION = 'common.yaml#/components/schemas/Operation';
const PROBLEM = 'common.yaml#/components/schemas/Problem';
const MODEL = 'model.yaml#/components/schemas/Model';
const QUICK_PAGE = 'model.yaml#/components/schemas/QuickModelPage';
const QUICK = 'model.yaml#/components/schemas/QuickModel';
const USAGE = 'model.yaml#/components/schemas/ModelUsage';

// ---------------------------------------------------------------------------------------------------------- uploads

describe('uploadModelFile + file-check (R30, R31, #44)', () => {
  it('202 + Location; file-check succeeds with a FileCheckResult (type by content) in the contract shape', async () => {
    const res = await upload('alice-sub', 'organ.glb', FILES['organ.glb']);
    expect(res.status).toBe(202);
    expect(res.headers['location']).toBe(`/api/operations/${res.body.id}`);
    expect(res.body).toMatchObject({ kind: 'file-check', state: 'queued', resource: { type: 'model-upload' } });
    expectShape(OPERATION, res.body);
    await settle(res.body.id);
    const view = await http()
      .get(`/api/operations/${res.body.id}`)
      .set(await auth('alice-sub'));
    expect(view.body).toMatchObject({
      state: 'succeeded',
      result: { uploadId: res.body.resource.id, fileName: 'organ.glb', size: 64, fileType: 'glb' },
    });
    expectShape(OPERATION, view.body);
    expect(scanner.scans).toBeGreaterThan(0);
  });

  it('a file whose name lies about its content is refused (FILE_TYPE_MISMATCH) and deleted', async () => {
    const res = await upload('alice-sub', 'texture.jpg', Buffer.from('<svg onload="alert(1)"/>'));
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'FILE_TYPE_MISMATCH', params: { fileName: 'texture.jpg' } });
    expect(op.error?.errors?.[0]?.code).toBe('FILE_TYPE_UNKNOWN');
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it.each([
    ['a PNG cut in half', png().subarray(0, 40)],
    ['a PNG of its header only', png().subarray(0, 33)],
    ['a PNG whose data unpacks to too little', png(5)],
    ['a PNG whose data is not compressed data', png(9, Buffer.alloc(20, 7))],
    ['a JPEG header followed by garbage', Buffer.concat([jpeg().subarray(0, 4), Buffer.alloc(60, 3)])],
    ['a JPEG cut before its end', jpeg().subarray(0, 40)],
  ])('%s is refused as a damaged picture and deleted', async (_, content) => {
    const res = await upload('alice-sub', 'texture.png', content);
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'IMAGE_INVALID' });
    expect(op.error?.errors?.[0]?.code).toBe('IMAGE_BROKEN');
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it('a sound PNG passes', async () => {
    await cleanUpload('alice-sub', 'texture.png', png());
  });

  it('a GLB with nothing to draw is refused with that reason and deleted', async () => {
    const res = await upload('alice-sub', 'organ.glb', gltf({ ...DRAWABLE, meshes: [] }));
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'FILE_TYPE_MISMATCH', params: { fileName: 'organ.glb' } });
    expect(op.error?.errors?.[0]?.code).toBe('GLB_NO_GEOMETRY');
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it.each([
    ['from its first line', Buffer.from('#ff0000;Kr\xe8ek\n', 'latin1')],
    ['past the sniffed head', Buffer.from(`${'#ff0000;A\n'.repeat(7000)}#00ff00;Kr\xe8ek\n`, 'latin1')],
  ])('an areas CSV that is not UTF-8 %s is refused with that reason', async (_, content) => {
    const res = await upload('alice-sub', 'areas.csv', content);
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'FILE_TYPE_MISMATCH' });
    expect(op.error?.errors?.[0]?.code).toBe('CSV_ENCODING');
  });

  const DRACO = 'KHR_draco_mesh_compression';
  const KTX2 = 'KHR_texture_basisu';
  const OVER_JSON_LIMIT = 'x'.repeat(4 * 1024 * 1024);

  it.each([
    ['requires Draco', requiring(DRACO), 'DRACO'],
    ['uses Draco with a fallback (the loader fails on it too)', { extensionsUsed: [DRACO] }, 'DRACO'],
    ['requires KTX2 textures', requiring(KTX2), 'KTX2'],
    ['requires both', requiring(DRACO, KTX2), 'DRACO_AND_KTX2'],
    [
      'uses a KTX2 texture without a fallback',
      {
        extensionsUsed: [KTX2],
        images: [{ uri: 'a.ktx2' }],
        textures: [{ extensions: { [KTX2]: { source: 0 } } }],
        materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      },
      'KTX2',
    ],
    ['has its JSON chunk beyond the sniffed head', { extras: 'x'.repeat(100_000), ...requiring(DRACO) }, 'DRACO'],
  ])('a GLB that %s is refused (MODEL_COMPRESSION_UNSUPPORTED) and deleted', async (_, json, compression) => {
    const res = await upload('alice-sub', 'organ.glb', gltf(json));
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({
      code: 'MODEL_COMPRESSION_UNSUPPORTED',
      params: { fileName: 'organ.glb', compression },
    });
    expect((await uploads().findOne({ _id: new ObjectId(res.body.resource.id as string) }))?.state).toBe('failed');
    expect(await gridFiles().countDocuments()).toBe(0);
  });

  it.each([
    ['requires Meshopt and quantisation', gltf(requiring('EXT_meshopt_compression', 'KHR_mesh_quantization'))],
    ['requires extensions the loader only warns about', gltf(requiring('VENDOR_magic', 'KHR_materials_variants'))],
    ['uses KTX2 textures with a fallback', gltf({ ...DRAWABLE, extensionsUsed: [KTX2] })],
    // A header that cannot be read cheaply or at all is left to the viewer, as before.
    ['declares a JSON chunk far beyond the file', gltf(requiring(DRACO), 0xffffffff)],
    ['has a truncated JSON chunk', gltf('{"extensionsRequired":["KHR_draco_mesh_compression"')],
    ['has a JSON chunk that is not an object', gltf('null')],
  ])('a GLB that %s passes', async (_, content) => {
    await cleanUpload('alice-sub', 'organ.glb', content);
  });

  it('a GLB with a JSON chunk over the read limit passes unchecked, with a warning that names no file', async () => {
    const before = log.lines().length;
    const id = await cleanUpload(
      'alice-sub',
      'secret-name.glb',
      gltf({ extras: OVER_JSON_LIMIT, ...requiring(DRACO) }),
    );
    const warning = log
      .lines()
      .slice(before)
      .find((l) => l['event.action'] === 'glb-not-checked');
    expect(warning).toMatchObject({ 'log.level': 'warn', 'mish.upload.id': id });
    expect(JSON.stringify(warning)).not.toContain('secret-name');
  });

  it('OBJ: a path in mtllib is refused with its line; a plain mtllib name passes (warning only)', async () => {
    const bad = await upload('alice-sub', 'bad.obj', Buffer.from('v 0 0 0\nvt 0 0\nf 1 1 1\nmtllib ../../etc/x.mtl\n'));
    const failed = await settle(bad.body.id);
    expect(failed.error).toMatchObject({ code: 'FILE_TYPE_MISMATCH' });
    expect(failed.error?.errors).toEqual([{ pointer: '/file', code: 'OBJ_EXTERNAL_REFERENCE', params: { line: 4 } }]);
    await cleanUpload('alice-sub', 'femur.obj');
  });

  it('an empty file is refused at once; a file over the limit is 413 FILE_TOO_LARGE and nothing is stored', async () => {
    const empty = await upload('alice-sub', 'empty.glb', Buffer.alloc(0));
    expect(empty.status).toBe(422);
    expect(empty.body).toMatchObject({ code: 'FILE_TYPE_MISMATCH', errors: [{ code: 'FILE_EMPTY' }] });
    const big = await upload('alice-sub', 'big.glb', glb(MAX_BYTES + 1));
    expect(big.status).toBe(413);
    expect(big.body).toMatchObject({ code: 'FILE_TOO_LARGE', params: { fileName: 'big.glb' } });
    expectShape(PROBLEM, big.body);
    expect(await gridFiles().countDocuments()).toBe(0);
    expect(await uploads().countDocuments()).toBe(0);
  });

  it('a path in the multipart file name is stored as its last segment only (T-B4-05)', async () => {
    const id = await cleanUpload('alice-sub', '..\\..\\windows\\organ.glb', FILES['organ.glb']);
    expect((await uploads().findOne({ _id: new ObjectId(id) }))?.fileName).toBe('organ.glb');
  });

  it('a name with accents is kept, in one Unicode form, for the upload, the model and its download (#928)', async () => {
    const name = '\u017d\u00edly p\u0159\u00ed\u010dn\u00e9.glb';
    const id = await cleanUpload('alice-sub', name.normalize('NFD'), FILES['organ.glb']);
    expect((await uploads().findOne({ _id: new ObjectId(id) }))?.fileName).toBe(name);
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', files: { uploadId: id, name: name.normalize('NFD'), fileSenseType: 'MODEL' } });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    const doc = (await models().findOne({ _id: new ObjectId(op.resource!.id) }))!;
    expect(doc.files?.name).toBe(name);
    const file = await http()
      .get(`/api/models/${op.resource!.id}/files/${doc.files!.id}`)
      .set(await auth('alice-sub'));
    expect(file.status).toBe(200);
    expect(file.headers['content-disposition']).toContain(`filename*=UTF-8''${encodeURIComponent(name)}`);
  });

  it('missing or malformed Idempotency-Key is 400; a body that is not multipart is 400', async () => {
    const noKey = await http()
      .post('/api/models/uploads')
      .set(await auth('alice-sub'))
      .attach('file', FILES['organ.glb'], 'organ.glb');
    expect(noKey.status).toBe(400);
    const json = await http()
      .post('/api/models/uploads')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ file: 'x' });
    expect(json.status).toBe(400);
  });

  it('R31: malware → failed MALWARE_DETECTED, the file is deleted at once, the audit has sha256 and signature', async () => {
    scanner.mode = 'infected';
    const res = await upload('alice-sub', 'eicar.jpg', jpeg(9));
    const op = await settle(res.body.id);
    expect(op.error).toMatchObject({ code: 'MALWARE_DETECTED', params: { fileName: 'eicar.jpg' } });
    expect(JSON.stringify(op.error)).not.toContain('Eicar'); // the teacher never sees the signature
    expect(await gridFiles().countDocuments()).toBe(0);
    expect((await uploads().findOne({ _id: new ObjectId(res.body.resource.id) }))?.state).toBe('failed');
    const audit = log
      .lines()
      .find((l) => l['event.action'] === 'virus-scan' && l['mish.entity.id'] === res.body.resource.id);
    expect(audit).toMatchObject({
      'event.dataset': 'mish.audit',
      'event.outcome': 'failure',
      'user.id': 'alice-sub',
      'mish.reason': 'MALWARE_DETECTED',
      'mish.malware.signature': 'Eicar-Test-Signature',
    });
    expect(audit?.['file.hash.sha256']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('the database fails while the file is stored: 503 to send again, not an interrupted upload (#723)', async () => {
    const down = loseDatabaseOnInsert(`${FILES_BUCKET}.chunks`);
    try {
      const res = await upload('alice-sub', 'organ.glb', FILES['organ.glb']);
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
      expect(res.headers['retry-after']).toBe('5');
    } finally {
      down.mockRestore();
    }
    expect(await gridFiles().countDocuments()).toBe(0);
    expect(await uploads().countDocuments()).toBe(0);
  });

  it('antivirus down: the operation says the check takes longer and tries at least once a minute (#723)', async () => {
    scanner.mode = 'unavailable';
    const res = await upload('alice-sub', 'organ.glb', FILES['organ.glb']);
    await expect
      .poll(async () => (await t.db.collection(OPERATIONS_COLLECTION).findOne({ _id: res.body.id }))?.['progress'], {
        timeout: 5_000,
      })
      .toEqual({ percent: 5, step: 'VIRUS_SCAN_DELAYED' });
    const { kinds } = app.get(QueueWorker) as unknown as {
      kinds: Map<
        string,
        { backoffBaseMs: number; scanRetry: { maxAttempts: number; backoffMaxMs: number; windowMs: number } }
      >;
    };
    const { backoffBaseMs, scanRetry } = kinds.get('operation:file-check')!;
    expect(scanRetry.backoffMaxMs).toBe(60_000);
    expect(scanRetry.windowMs).toBe(30 * 60_000);
    // The file still waits as long as before for clamd to come back: about half an hour.
    let window = 0;
    for (let attempt = 1; attempt < scanRetry.maxAttempts; attempt++)
      window += backoffMs(attempt, backoffBaseMs, scanRetry.backoffMaxMs);
    expect(window).toBeGreaterThanOrEqual(25 * 60_000);
  });

  it('clamd unavailable: the operation keeps retrying (running), and createModel with the file is 409 FILE_SCAN_PENDING', async () => {
    scanner.mode = 'unavailable';
    const m = await upload('alice-sub', 'organ.glb', FILES['organ.glb']);
    await expect.poll(async () => (await ops().findOne({ _id: m.body.id }))?.state, { timeout: 5_000 }).toBe('running');
    await expect
      .poll(
        async () =>
          (
            (await t.db.collection(JOBS_COLLECTION).findOne({ kind: 'operation:file-check' }))?.['failures'] as
              unknown[] | undefined
          )?.length,
        { timeout: 5_000 },
      )
      .toBeGreaterThan(0);
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', files: { uploadId: m.body.resource.id, fileSenseType: 'MODEL' } });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'FILE_SCAN_PENDING', params: { fileNames: ['organ.glb'] } });
    expect((await ops().findOne({ _id: m.body.id }))?.state).toBe('running');
    expect(await models().countDocuments()).toBe(0);
  });
});

describe('upload idempotency (OPS-006: key + user + name + size + SHA-256)', () => {
  it('the same file with the same key returns the original operation; no second file is stored', async () => {
    const idem = key();
    const first = await upload('alice-sub', 'organ.glb', FILES['organ.glb'], idem);
    const second = await upload('alice-sub', 'organ.glb', FILES['organ.glb'], idem);
    expect(second.status).toBe(202);
    expect(second.body.id).toBe(first.body.id);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(await gridFiles().countDocuments()).toBe(1);
    expect(await ops().countDocuments({ kind: 'file-check' })).toBe(1);
  });

  it('another content with the same key is 422 IDEMPOTENCY_KEY_MISMATCH and its stream is dropped', async () => {
    const idem = key();
    await upload('alice-sub', 'organ.glb', FILES['organ.glb'], idem);
    const other = await upload('alice-sub', 'organ.glb', glb(128), idem);
    expect(other.status).toBe(422);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_MISMATCH');
    expect(await gridFiles().countDocuments()).toBe(1);
  });

  it('concurrent repeats: exactly one file and one operation', async () => {
    const idem = key();
    const results = await Promise.all(
      [1, 2, 3, 4].map(() => upload('alice-sub', 'organ.glb', FILES['organ.glb'], idem)),
    );
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    expect(results.every((r) => r.status === 202)).toBe(true);
    expect(await gridFiles().countDocuments()).toBe(1);
    expect(await uploads().countDocuments()).toBe(1);
  });

  it('the same key from another user is that user own upload', async () => {
    const idem = key();
    const a = await upload('alice-sub', 'organ.glb', FILES['organ.glb'], idem);
    const b = await upload('dana-sub', 'organ.glb', FILES['organ.glb'], idem);
    expect(b.body.id).not.toBe(a.body.id);
    expect(await gridFiles().countDocuments()).toBe(2);
  });
});

// ------------------------------------------------------------------------------------------------- create and read

describe('createModel + model-processing (R30, MOD-001..007, FILE-001..005, FILE-010)', () => {
  it('MOD-002, MOD-004, MOD-006, FILE-001: textures and areas once, author, trimmed name, ModelChanged', async () => {
    const before = Date.now();
    const { id, doc, uploads: u } = await createModel('alice-sub', '  Femur  ');
    expect(doc).toMatchObject({
      name: 'Femur',
      creatorId: 'alice-sub',
      ownerId: 'alice-sub',
      state: 'draft',
      processingState: 'ready',
      version: 1,
      hasTextures: true,
      pending: null,
    });
    expect(doc.created.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(doc.updated).toEqual(doc.created);
    // MOD-029: a texture has its own stable id, not the file's; its areas carry stable ids too (ADR 0009 R88)
    expect(doc.mainTexture).toMatchObject({ textureFileId: u.main, isPrimary: true, csvContent: null, areas: [] });
    expect(doc.mainTexture!.id).not.toBe(u.main);
    expect(doc.otherTextures).toEqual([
      expect.objectContaining({
        textureFileId: u.detail,
        isPrimary: false,
        csvContent: '#AABBCC;Lalok\n#00ff00;Krk\n',
        modelId: u.m,
        areas: [
          { areaId: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), color: '#aabbcc', name: 'Lalok' },
          { areaId: expect.stringMatching(/^[A-Za-z0-9_-]{1,64}$/), color: '#00ff00', name: 'Krk' },
        ],
      }),
    ]);
    expect(
      new Set([doc.mainTexture!.id, doc.otherTextures[0]!.id, ...doc.otherTextures[0]!.areas.map((a) => a.areaId)])
        .size,
    ).toBe(4);
    expect(doc.files).toMatchObject({ id: u.m, senseType: 'MODEL', name: 'organ.glb' });
    expect(doc.fileIds.sort()).toEqual([u.m, u.main, u.detail, u.csv].sort());
    const changed = await outbox().findOne({ type: 'ModelChanged' });
    expect(changed?.data).toEqual({ modelId: id, name: 'Femur', state: 'draft', version: 1, ownerId: 'alice-sub' });
  });

  it('R38 (contract): the detail carries csvContent, the listing and the summary do not', async () => {
    const { id } = await createModel();
    const detail = await http()
      .get(`/api/models/${id}`)
      .set(await auth('alice-sub'));
    expectShape(MODEL, detail.body);
    expect(detail.body.otherTextures[0].csvContent).toContain('Lalok');
    const list = await http()
      .get('/api/models')
      .set(await auth('alice-sub'));
    expectShape(QUICK_PAGE, list.body);
    expect(JSON.stringify(list.body)).not.toContain('csvContent');
    expect(JSON.stringify(list.body)).not.toContain('Lalok');
    // The CSV text does not even leave Mongo for a list page (projection).
    const page = await app
      .get(ModelsService)
      .list(
        { page: 0, size: 10, sortBy: 'name', sortDir: 'asc' },
        { unrestricted: true, anyOf: [] },
        { sub: 'alice-sub', roles: new Set(['teacher']) },
      );
    expect(page.elements[0]?.otherTextures[0]?.csvContent).toBeUndefined();
    const summary = await http()
      .get(`/api/models/${id}/summary`)
      .set(await auth('alice-sub'));
    expectShape(QUICK, summary.body);
    expect(JSON.stringify(summary.body)).not.toContain('csvContent');
  });

  it('MOD-003 / MOD-005: only a model file → no textures, hasTextures false', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Holý', files: { uploadId: m, fileSenseType: 'MODEL' } });
    const op = await settle(res.body.id);
    const doc = await models().findOne({ _id: new ObjectId(op.resource!.id) });
    expect(doc).toMatchObject({ mainTexture: null, otherTextures: [], hasTextures: false });
  });

  it('MOD-005: isAdvanced is not accepted by the contract', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'X', isAdvanced: true, files: { uploadId: m, fileSenseType: 'MODEL' } });
    expect(res.status).toBe(400);
  });

  it('MOD-001: a texture as the root is refused, nothing is stored', async () => {
    const tex = await cleanUpload('alice-sub', 'main.jpg');
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'X', files: { uploadId: tex, fileSenseType: 'MAIN_TEXTURE' } });
    expect(res.status).toBe(422);
    expect(res.body.errors.map((e: { code: string }) => e.code)).toContain('ROOT_NOT_MODEL');
    expect(await models().countDocuments()).toBe(0);
    expect((await uploads().findOne({ _id: new ObjectId(tex) }))?.modelId).toBeNull();
  });

  it('MOD-007: a blank name is refused with the field', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: '   ', files: { uploadId: m, fileSenseType: 'MODEL' } });
    expect(res.status).toBe(422);
    expect(res.body.errors).toEqual([{ pointer: '/name', code: 'REQUIRED' }]);
  });

  it('FILE-003 / R30: unknown, foreign or already used uploads are 422 UPLOAD_UNKNOWN with the name', async () => {
    const foreign = await cleanUpload('dana-sub', 'organ.glb');
    const send = async (uploadId: string, name?: string) =>
      http()
        .post('/api/models')
        .set(await auth('alice-sub'))
        .set('Idempotency-Key', key())
        .send({ name: 'X', files: { uploadId, ...(name === undefined ? {} : { name }), fileSenseType: 'MODEL' } });
    const unknown = await send(new ObjectId().toHexString(), 'missing.glb');
    expect(unknown.status).toBe(422);
    expect(unknown.body.errors[0]).toMatchObject({ code: 'UPLOAD_UNKNOWN', params: { name: 'missing.glb' } });
    expect((await send(foreign)).body.errors[0].code).toBe('UPLOAD_UNKNOWN');
    const { uploads: u } = await createModel();
    expect((await send(u.m)).body.errors[0].code).toBe('UPLOAD_UNKNOWN');
  });

  it('a createModel refused in its transaction is not audited as created', async () => {
    const before = log.lines().length;
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'X', files: { uploadId: new ObjectId().toHexString(), fileSenseType: 'MODEL' } });
    expect([res.status, res.body.errors?.[0]?.code]).toEqual([422, 'UPLOAD_UNKNOWN']);
    const audited = log
      .lines()
      .slice(before)
      .filter((l) => l['event.dataset'] === 'mish.audit');
    expect(audited.filter((l) => l['event.action'] === 'create')).toEqual([]);
  });

  it('FILE-002 / FILE-004 / FILE-005 / FILE-013 over HTTP', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const tex = await cleanUpload('alice-sub', 'detail.jpg');
    const csv = await cleanUpload('alice-sub', 'detail.csv');
    const post = async (files: unknown) =>
      http()
        .post('/api/models')
        .set(await auth('alice-sub'))
        .set('Idempotency-Key', key())
        .send({ name: 'X', files });
    const cycle = await post({
      uploadId: m,
      fileSenseType: 'MODEL',
      relatedFiles: [{ uploadId: m, fileSenseType: 'MODEL' }],
    });
    expect(cycle.body.errors.map((e: { code: string }) => e.code)).toContain('TREE_CYCLE');
    const wrongType = await post({
      uploadId: m,
      fileSenseType: 'MODEL',
      relatedFiles: [{ uploadId: csv, fileSenseType: 'MAIN_TEXTURE' }],
    });
    expect(wrongType.body.errors[0].code).toBe('FILE_ROLE_TYPE_MISMATCH');
    // FILE-002: one texture in two branches is stored once.
    const shared = await post({
      uploadId: m,
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: tex, fileSenseType: 'MAIN_TEXTURE' },
        { uploadId: tex, fileSenseType: 'OTHER_TEXTURE', relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }] },
      ],
    });
    expect(shared.status).toBe(202);
    const op = await settle(shared.body.id);
    const doc = await models().findOne({ _id: new ObjectId(op.resource!.id) });
    expect(doc?.fileIds.sort()).toEqual([m, tex, csv].sort());
    expect(doc?.mainTexture?.textureFileId).toBe(tex);
    expect(doc?.otherTextures[0]?.textureFileId).toBe(tex);
    // MOD-029: one file, two textures – each with its own stable id
    expect(doc?.mainTexture?.id).not.toBe(doc?.otherTextures[0]?.id);
  });

  it('FILE-010 on the server: a bad CSV fails the operation with its lines; the model is gone, the uploads usable again', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const tex = await cleanUpload('alice-sub', 'detail.jpg');
    const csv = await cleanUpload(
      'alice-sub',
      'detail.csv',
      Buffer.from('#ff0000;Head\ninvalid-row\n#00ff00;Neck\nred;x'),
    );
    const files = {
      uploadId: m,
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: tex, fileSenseType: 'OTHER_TEXTURE', relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }] },
      ],
    };
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'X', files });
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'CSV_INVALID', params: { fileName: 'detail.csv', lines: [2, 4] } });
    expect(await models().countDocuments()).toBe(0);
    expect(await uploads().countDocuments({ modelId: null })).toBe(3);
    // Fix only the CSV, keep the other files (model.yaml createModel).
    const fixed = await cleanUpload('alice-sub', 'detail.csv');
    files.relatedFiles[0]!.relatedFiles[0]!.uploadId = fixed;
    const again = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'X', files });
    expect((await settle(again.body.id)).state).toBe('succeeded');
  });

  it('two createModel with the same uploads at once: one model, the other UPLOAD_UNKNOWN', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const body = { name: 'X', files: { uploadId: m, fileSenseType: 'MODEL' } };
    const results = await Promise.all(
      [1, 2].map(async () =>
        http()
          .post('/api/models')
          .set(await auth('alice-sub'))
          .set('Idempotency-Key', key())
          .send(body),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([202, 422]);
  });

  it('the same Idempotency-Key repeats createModel without a second model', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const idem = key();
    const send = async () =>
      http()
        .post('/api/models')
        .set(await auth('alice-sub'))
        .set('Idempotency-Key', idem)
        .send({ name: 'X', files: { uploadId: m, fileSenseType: 'MODEL' } });
    const a = await send();
    const b = await send();
    expect(b.body.id).toBe(a.body.id);
    expect(await models().countDocuments()).toBe(1);
  });
});

describe('model-processing is fenced (W7 DEVCR M2: a stale attempt commits nothing)', () => {
  it('an attempt that lost its lease does not switch the model', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const doc = await seedModel({
      processingState: 'processing',
      files: null,
      fileIds: [],
      pending: { files: { uploadId: m, fileSenseType: 'MODEL' }, operationId: 'op-stale' },
    });
    await uploads().updateOne({ _id: new ObjectId(m) }, { $set: { modelId: doc._id.toHexString() } });
    const service = app.get(ModelProcessor) as unknown as { process(ctx: unknown): Promise<unknown> };
    const client = appClient();
    const ctx = {
      operationId: 'op-stale',
      payload: { modelId: doc._id.toHexString(), mode: 'create' },
      attempt: 1,
      signal: new AbortController().signal,
      client,
      db: client.db(),
      progress: async () => undefined,
      fence: async () => {
        throw new Error('lease lost');
      },
    };
    await expect(service.process(ctx)).rejects.toThrow('lease lost');
    expect(await models().findOne({ _id: doc._id })).toMatchObject({
      processingState: 'processing',
      files: null,
      fileIds: [],
    });
    expect(await outbox().countDocuments({ type: 'ModelChanged' })).toBe(0);
  });

  it('an attempt that lost its lease does not compensate the files it refuses', async () => {
    const [m, tex, csv] = [
      await cleanUpload('alice-sub', 'organ.glb'),
      await cleanUpload('alice-sub', 'detail.jpg'),
      await cleanUpload('alice-sub', 'detail.csv', Buffer.from('#ff0000;Head\ninvalid-row\n')),
    ];
    const doc = await seedModel({
      processingState: 'processing',
      files: null,
      fileIds: [],
      pending: {
        files: {
          uploadId: m,
          fileSenseType: 'MODEL',
          relatedFiles: [
            {
              uploadId: tex,
              fileSenseType: 'OTHER_TEXTURE',
              relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }],
            },
          ],
        },
        operationId: 'op-stale',
      },
    });
    const id = doc._id.toHexString();
    const reserved = { _id: { $in: [m, tex, csv].map((x) => new ObjectId(x)) }, modelId: id };
    await uploads().updateMany({ _id: reserved._id }, { $set: { modelId: id } });
    const service = app.get(ModelProcessor) as unknown as { process(ctx: unknown): Promise<unknown> };
    const client = appClient();
    await expect(
      service.process({
        operationId: 'op-stale',
        payload: { modelId: id, mode: 'create' },
        attempt: 1,
        signal: new AbortController().signal,
        client,
        db: client.db(),
        progress: async () => undefined,
        fence: async () => {
          throw new Error('lease lost');
        },
        fail: async () => undefined,
      }),
    ).rejects.toThrow('lease lost');
    expect(await models().findOne({ _id: doc._id })).toMatchObject({ pending: { operationId: 'op-stale' } });
    expect(await uploads().countDocuments(reserved)).toBe(3);
    expect(await outbox().countDocuments({ type: 'ModelDeleted' })).toBe(0);
  });
});

describe('MOD-013 / MOD-014 / D7 reading', () => {
  it('MOD-013: a malformed id is 400, an unknown one 404', async () => {
    expect(
      (
        await http()
          .get('/api/models/a.b')
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(400);
    expect(
      (
        await http()
          .get(`/api/models/${new ObjectId().toHexString()}`)
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(404);
    expect(
      (
        await http()
          .get('/api/models/nope')
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(404);
  });

  it('D7: a student gets a draft as 404 and never counts it in total; state=draft is an empty list for him', async () => {
    const draft = await seedModel({ name: 'Koncept' });
    const pub = await seedModel({ name: 'Hotový', state: 'published' });
    const student = await auth('bart-sub', ['student']);
    expect((await http().get(`/api/models/${draft._id.toHexString()}`).set(student)).status).toBe(404);
    expect((await http().get(`/api/models/${pub._id.toHexString()}`).set(student)).status).toBe(200);
    const list = await http().get('/api/models').set(student);
    expect(list.body.total).toBe(1);
    expect(list.body.elements.map((e: { name: string }) => e.name)).toEqual(['Hotový']);
    expect((await http().get('/api/models?state=draft').set(student)).body).toEqual({
      total: 0,
      page: 0,
      elements: [],
    });
    expect(
      (
        await http()
          .get('/api/models')
          .set(await auth('dana-sub'))
      ).body.total,
    ).toBe(2);
  });

  it('M3-12: the conversion warning reaches a teacher and an admin only; a student gets null in every read', async () => {
    const warning = {
      code: 'MODEL_CONVERSION_FAILED',
      params: { reason: 'RESOURCE_LIMIT', fileName: 'organ.obj' },
    } as const;
    const id = (
      await seedModel({ name: 'Varování', state: 'published', conversionWarning: warning })
    )._id.toHexString();
    const reads = [`/api/models/${id}`, `/api/models/${id}/summary`];
    for (const [roles, expected] of [
      [['student'], null],
      [['teacher'], warning],
      [['admin'], warning],
    ] as const) {
      const who = await auth(`${roles[0]}-sub`, [...roles]);
      for (const url of reads) expect((await http().get(url).set(who)).body.conversionWarning).toEqual(expected);
      const list = await http().get('/api/models').set(who);
      expect(list.body.elements[0].conversionWarning).toEqual(expected);
      const batch = await http().get(`/api/models/batch?ids=${id}`).set(who);
      expect(batch.body[0].conversionWarning).toEqual(expected);
    }
  });

  it('MOD-014: listModelsByIds keeps the requested order, drops duplicates, missing and invisible ones; at most 20', async () => {
    const a = (await seedModel({ name: 'A', state: 'published' }))._id.toHexString();
    const b = (await seedModel({ name: 'B', state: 'published' }))._id.toHexString();
    const draft = (await seedModel({ name: 'D' }))._id.toHexString();
    const gone = new ObjectId().toHexString();
    const q = [b, a, gone, b, draft].map((id) => `ids=${id}`).join('&');
    const student = await http()
      .get(`/api/models/batch?${q}`)
      .set(await auth('bart-sub', ['student']));
    expect(student.body.map((m: { id: string }) => m.id)).toEqual([b, a]);
    for (const m of student.body) expectShape(MODEL, m);
    const teacher = await http()
      .get(`/api/models/batch?${q}`)
      .set(await auth('dana-sub'));
    expect(teacher.body.map((m: { id: string }) => m.id)).toEqual([b, a, draft]);
    const many = Array.from({ length: 21 }, () => `ids=${new ObjectId().toHexString()}`).join('&');
    expect(
      (
        await http()
          .get(`/api/models/batch?${many}`)
          .set(await auth('dana-sub'))
      ).status,
    ).toBe(400);
    expect(
      (
        await http()
          .get('/api/models/batch')
          .set(await auth('dana-sub'))
      ).status,
    ).toBe(400);
  });

  it('searchText / name filter: case- and diacritic-insensitive substring of the name (#89)', async () => {
    await seedModel({ name: 'Lebka příčná' });
    await seedModel({ name: 'Femur' });
    const res = await http()
      .get('/api/models?searchText=PRICNA')
      .set(await auth('dana-sub'));
    expect(res.body.elements.map((e: { name: string }) => e.name)).toEqual(['Lebka příčná']);
    expect(
      (
        await http()
          .get('/api/models?name=fem')
          .set(await auth('dana-sub'))
      ).body.total,
    ).toBe(1);
    expect(
      (
        await http()
          .get('/api/models?searchText=.*')
          .set(await auth('dana-sub'))
      ).body.total,
    ).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------- publication and versions

describe('publication (#46), versions (MOD-018, R36), owner (#113)', () => {
  it('MOD-054: a student is told the owner’s name only, without the creator’s', async () => {
    await http()
      .get('/api/models')
      .set(await auth('alice-sub'));
    const m = await seedModel({ state: 'published', ownerId: 'alice-sub', creatorName: 'Kdo Založil' });
    const res = await http()
      .get(`/api/models/${m._id.toHexString()}`)
      .set(await auth('bart', ['student']));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ownerId: 'alice-sub', creatorName: null });
    expect(res.body).toHaveProperty('ownerName');
    expect(JSON.stringify(res.body)).not.toContain('Kdo Založil');
  });

  it('a model still processing cannot be published (409 MODEL_PROCESSING); ready → published, ModelPublished, idempotent', async () => {
    const processing = await seedModel({ processingState: 'processing', files: null, fileIds: [] });
    const res = await http()
      .post(`/api/models/${processing._id.toHexString()}/publish`)
      .set(await auth('alice-sub'))
      .send({ version: 1 });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('MODEL_PROCESSING');

    const { id } = await createModel();
    const pub = await http()
      .post(`/api/models/${id}/publish`)
      .set(await auth('alice-sub'))
      .send({ version: 1 });
    expect(pub.status).toBe(200);
    expectShape(MODEL, pub.body);
    expect(pub.body).toMatchObject({ state: 'published', version: 2 });
    expect(await outbox().findOne({ type: 'ModelPublished' })).toMatchObject({ data: { modelId: id, version: 2 } });
    const again = await http()
      .post(`/api/models/${id}/publish`)
      .set(await auth('alice-sub'))
      .send({ version: 2 });
    expect(again.body).toMatchObject({ state: 'published', version: 2 });
    expect(await outbox().countDocuments({ type: 'ModelPublished' })).toBe(1);
    const un = await http()
      .post(`/api/models/${id}/unpublish`)
      .set(await auth('alice-sub'))
      .send({ version: 2 });
    expect(un.body).toMatchObject({ state: 'draft', version: 3 });
    expect(await outbox().countDocuments({ type: 'ModelUnpublished' })).toBe(1);
  });

  it('#1062: the conflict says who published or saved the model last', async () => {
    const id = (await seedModel({ version: 1, state: 'draft' }))._id.toHexString();
    const publish = async (sub: string, version: number) =>
      http()
        .post(`/api/models/${id}/publish`)
        .set(await auth(sub))
        .send({ version });
    expect((await publish('alice-sub', 1)).status).toBe(200);
    expect((await publish('alice-sub', 1)).body.params).toEqual({ currentVersion: 2, savedBySelf: true });
    const admin = await http()
      .post(`/api/models/${id}/unpublish`)
      .set(await auth('carol-sub', ['admin']))
      .send({ version: 1 });
    expect(admin.body.params).toEqual({ currentVersion: 2, savedByName: 'alice-sub' });
  });

  it('#1062: an edit of the model stores who saved it', async () => {
    const id = (await seedModel({ version: 1 }))._id.toHexString();
    const put = async () =>
      http()
        .put(`/api/models/${id}`)
        .set(await auth('alice-sub'))
        .set('Idempotency-Key', key())
        .send({ name: 'B', version: 1 });
    expect((await put()).status).toBe(202);
    expect((await put()).body.params).toEqual({ currentVersion: 2, savedBySelf: true });
  });

  it('#1062: a change of the model’s owner stores who saved it', async () => {
    const id = (await seedModel({ version: 1 }))._id.toHexString();
    const move = async () =>
      http()
        .put(`/api/models/${id}/owner`)
        .set(await auth('carol-sub', ['admin']))
        .send({ ownerId: 'dana-sub', version: 1 });
    expect((await move()).status).toBe(200);
    expect((await move()).body.params).toEqual({ currentVersion: 2, savedBySelf: true });
  });

  it('MOD-018: a stale version is 409 VERSION_CONFLICT with currentVersion and changes nothing', async () => {
    const m = await seedModel({ version: 4 });
    const id = m._id.toHexString();
    const stale = await http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'B', version: 3 });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'VERSION_CONFLICT', params: { currentVersion: 4 } });
    expectShape(PROBLEM, stale.body);
    expect((await models().findOne({ _id: m._id }))?.name).toBe('Seed');
    for (const path of ['publish', 'unpublish'])
      expect(
        (
          await http()
            .post(`/api/models/${id}/${path}`)
            .set(await auth('alice-sub'))
            .send({ version: 1 })
        ).status,
      ).toBe(409);
    expect(
      (
        await http()
          .delete(`/api/models/${id}?version=3`)
          .set(await auth('alice-sub'))
      ).body.code,
    ).toBe('VERSION_CONFLICT');
    expect(
      (
        await http()
          .delete(`/api/models/${id}`)
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(400);
    expect(await models().countDocuments()).toBe(1);
  });

  it('updateModel without files: 202 with a succeeded operation, version + 1, MOD-006 trim, ModelChanged', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    const res = await http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: '  Nový  ', studentDescription: 'Popis', version: 1 });
    expect(res.status).toBe(202);
    expectShape(OPERATION, res.body);
    expect(res.body).toMatchObject({ state: 'succeeded', resource: { type: 'model', id } });
    expect(await models().findOne({ _id: m._id })).toMatchObject({
      name: 'Nový',
      studentDescription: 'Popis',
      version: 2,
    });
    expect(await outbox().findOne({ type: 'ModelChanged' })).toMatchObject({
      data: { modelId: id, name: 'Nový', version: 2 },
    });
  });

  it('MOD-008 / MOD-009: replacing files keeps id, author and created; switches on success; old files deleted after', async () => {
    const { id, doc, uploads: old } = await createModel('alice-sub', 'Old');
    const newModel = await cleanUpload('alice-sub', 'new.glb', glb(96));
    const res = await http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', version: 1, files: { uploadId: newModel, fileSenseType: 'MODEL' } });
    expect(res.status).toBe(202);
    // Until the switch the old files still serve.
    const during = await models().findOne({ _id: doc._id });
    expect(during?.fileIds).toContain(old.m);
    const op = await settle(res.body.id);
    expect(op.state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after).toMatchObject({
      name: 'Lebka',
      creatorId: 'alice-sub',
      processingState: 'ready',
      fileIds: [newModel],
      hasTextures: false,
    });
    expect(after.created).toEqual(doc.created);
    expect(after.updated.getTime()).toBeGreaterThan(doc.updated.getTime());
    for (const gone of Object.values(old)) expect(await gridFiles().findOne({ _id: new ObjectId(gone) })).toBeNull();
    const oldDownload = await http()
      .get(`/api/models/${id}/files/${old.m}`)
      .set(await auth('alice-sub'));
    expect(oldDownload.status).toBe(404);
  });

  it('changeModelOwner: only a known teacher (fail closed: 422 OWNER_NOT_TEACHER), creatorId stays, audit owner-changed', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    const admin = await auth('carol-sub', ['admin']);
    const refused = await http().put(`/api/models/${id}/owner`).set(admin).send({ ownerId: 'nobody-sub', version: 1 });
    expect(refused.status).toBe(422);
    expect(refused.body.errors).toEqual([{ pointer: '/ownerId', code: 'OWNER_NOT_TEACHER' }]);
    const ok = await http().put(`/api/models/${id}/owner`).set(admin).send({ ownerId: 'dana-sub', version: 1 });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ ownerId: 'dana-sub', creatorId: 'alice-sub', version: 2 });
    expect(ok.body.updated).toBe(m.updated.toISOString());
    expect(log.lines().some((l) => l['event.action'] === 'owner-changed' && l['mish.entity.id'] === id)).toBe(true);
    expect(await outbox().findOne({ type: 'ModelChanged' })).toMatchObject({ data: { ownerId: 'dana-sub' } });
  });

  it('#951: a teacher with a subject of 255 characters creates, owns and saves a model; 256 is refused', async () => {
    const sub = 't'.repeat(255);
    const { id } = await createModel(sub);
    owners.teachers.add(sub);
    const hand = async (ownerId: string, version: number) =>
      http()
        .put(`/api/models/${id}/owner`)
        .set(await auth('carol-sub', ['admin']))
        .send({ ownerId, version });
    const { version } = (await models().findOne({ _id: new ObjectId(id) }))!;
    expect((await hand('t'.repeat(256), version)).status).toBe(400);
    expect((await hand(sub, version)).status).toBe(200);
    const saved = await http()
      .put(`/api/models/${id}`)
      .set(await auth(sub))
      .set('Idempotency-Key', key())
      .send({ name: 'Znovu', version: version + 1 });
    expect(saved.status, JSON.stringify(saved.body)).toBe(202);
    expect((await settle(saved.body.id)).state).toBe('succeeded');
    expect(await models().findOne({ _id: new ObjectId(id) })).toMatchObject({ name: 'Znovu', ownerId: sub });
    const list = await http()
      .get(`/api/models?ownerId=${sub}`)
      .set(await auth(sub));
    expect([list.status, list.body.total]).toEqual([200, 1]);
    owners.teachers.delete(sub);
  });
});

describe('createModel and updateModel with a lost commit (#737)', () => {
  it('createModel: the repeat names the operation of the one model', async () => {
    const uploadId = await cleanUpload('alice-sub', 'organ.glb');
    const idempotency = key();
    const made = await repeatAfterLostCommit(
      appClient(),
      async () => (await models().countDocuments()) > 0,
      async () =>
        http()
          .post('/api/models')
          .set(await auth('alice-sub'))
          .set('Idempotency-Key', idempotency)
          .send({ name: 'Lebka', files: { uploadId, fileSenseType: 'MODEL' } }),
    );
    expect(await models().countDocuments()).toBe(1);
    expect((await ops().findOne({ _id: made! }))?.kind).toBe('model-processing');
  });

  it('updateModel: the repeat names the operation and raises no version again', async () => {
    const m = await seedModel({ version: 4 });
    const idempotency = key();
    const made = await repeatAfterLostCommit(
      appClient(),
      async () => (await models().findOne({ _id: m._id }))?.version === 5,
      async () =>
        http()
          .put(`/api/models/${m._id.toHexString()}`)
          .set(await auth('alice-sub'))
          .set('Idempotency-Key', idempotency)
          .send({ name: 'B', version: 4 }),
    );
    expect((await models().findOne({ _id: m._id }))?.version).toBe(5);
    expect(await ops().findOne({ _id: made! })).not.toBeNull();
  });
});

// ------------------------------------------------------------------------------------------- usage and deleting

describe('usage projection (R27, docs/events.md) and delete (MOD-010..012, W7-B)', () => {
  const chapter = (id: string, modelIds: string[], version: number, name: string | null = 'Mozek') => ({
    chapterId: id,
    name,
    state: 'draft',
    modelIds,
    version,
  });

  it('ChapterModelsChanged records the chapter on its models; getModelUsage and inUse read it', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    await chapterEvent('ChapterModelsChanged', chapter('ch-1', [id, 'not-an-id'], 1));
    await expect.poll(() => usageOf(m._id)).toEqual([{ id: 'ch-1', name: 'Mozek', state: 'draft' }]);
    const usage = await http()
      .get(`/api/models/${id}/usage`)
      .set(await auth('dana-sub'));
    expect(usage.body).toEqual({
      chapters: [{ id: 'ch-1', name: 'Mozek', state: 'draft' }],
      quizzes: [],
      hiddenQuizzes: 0,
    });
    expectShape(USAGE, usage.body);
    await seedModel({ name: 'Unused' });
    const inUse = await http()
      .get('/api/models?inUse=true')
      .set(await auth('dana-sub'));
    expect(inUse.body.elements.map((e: { id: string }) => e.id)).toEqual([id]);
    expect(
      (
        await http()
          .get('/api/models?inUse=false')
          .set(await auth('dana-sub'))
      ).body.total,
    ).toBe(1);
    // A student's inUse is ignored (no draft chapters revealed).
    await models().updateMany({}, { $set: { state: 'published' } });
    expect(
      (
        await http()
          .get('/api/models?inUse=true')
          .set(await auth('bart-sub', ['student']))
      ).body.total,
    ).toBe(2);
  });

  it('a newer change replaces the list; an older or repeated one is ignored; delete leaves a tombstone a late change cannot pass', async () => {
    const a = await seedModel({ name: 'A' });
    const b = await seedModel({ name: 'B' });
    const [ia, ib] = [a._id.toHexString(), b._id.toHexString()];
    await chapterEvent('ChapterModelsChanged', chapter('ch-1', [ia], 5));
    await expect.poll(() => usageOf(a._id)).toHaveLength(1);
    await chapterEvent('ChapterModelsChanged', chapter('ch-1', [ib], 6));
    await expect.poll(() => usageOf(b._id)).toHaveLength(1);
    expect(await usageOf(a._id)).toEqual([]);
    await chapterEvent('ChapterModelsChanged', chapter('ch-1', [ia], 5)); // delayed v5 after v6
    await chapterEvent('ChapterDeleted', { chapterId: 'ch-1', modelIds: [ib], version: 7 });
    await expect.poll(() => usageOf(b._id)).toEqual([]);
    await chapterEvent('ChapterModelsChanged', chapter('ch-1', [ia, ib], 6)); // late change after the delete
    await expect.poll(async () => await outbox().countDocuments({ status: 'pending' })).toBe(0);
    expect(await usageOf(a._id)).toEqual([]);
    expect(await usageOf(b._id)).toEqual([]);
    const tomb = await t.db.collection<UsageDocument>(USAGE_COLLECTION).findOne({ _id: 'ch-1' });
    expect(tomb).toMatchObject({ deleted: true, version: 7 });
    expect(tomb?.expireAt).toBeInstanceOf(Date);
  });

  it('the same event delivered twice applies once (dedup by eventId)', async () => {
    const m = await seedModel();
    const consumer = app.get(UsageConsumer);
    const event = {
      eventId: 'evt-1',
      type: 'ChapterModelsChanged',
      version: 1,
      occurredAt: new Date(),
      correlationId: 'c',
      aggregate: { type: 'chapter', id: 'ch-9' },
      data: chapter('ch-9', [m._id.toHexString()], 1),
    };
    for (let i = 0; i < 2; i++) {
      const session = appClient().startSession();
      await session.withTransaction(() => consumer.handle(event, session));
      await session.endSession();
    }
    expect(await usageOf(m._id)).toHaveLength(1);
  });

  it('MOD-010 / MOD-011: deleting a used model → 409 MODEL_IN_USE naming the chapters (id for a nameless one); nothing deleted', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    await chapterEvent('ChapterModelsChanged', chapter('ch-1', [id], 1));
    await chapterEvent('ChapterModelsChanged', chapter('ch-2', [id], 1, null));
    await expect.poll(async () => (await usageOf(m._id)).length).toBe(2);
    const res = await http()
      .delete(`/api/models/${id}?version=1`)
      .set(await auth('alice-sub'));
    expect(res.status).toBe(409);
    expectShape(PROBLEM, res.body);
    expect(res.body).toMatchObject({ code: 'MODEL_IN_USE', params: { quizzes: [] } });
    expect(res.body.params.chapters).toEqual(
      expect.arrayContaining([
        { id: 'ch-1', name: 'Mozek' },
        { id: 'ch-2', name: null },
      ]),
    );
    expect(await models().countDocuments()).toBe(1);
    expect(await gridFiles().countDocuments()).toBe(1);
    // Not the owner: 403, never the list (checked after authorization).
    expect(
      (
        await http()
          .delete(`/api/models/${id}?version=1`)
          .set(await auth('dana-sub'))
      ).status,
    ).toBe(403);
  });

  it('MOD-012 / FILE-006: deleting an unused model removes the document and every file; ModelDeleted with version + 1', async () => {
    const { id, doc } = await createModel();
    const res = await http()
      .delete(`/api/models/${id}?version=1`)
      .set(await auth('alice-sub'));
    expect(res.status).toBe(204);
    expect(await models().countDocuments()).toBe(0);
    for (const f of doc.fileIds) expect(await gridFiles().findOne({ _id: new ObjectId(f) })).toBeNull();
    expect(await uploads().countDocuments({ modelId: id })).toBe(0);
    expect(await outbox().findOne({ type: 'ModelDeleted' })).toMatchObject({
      data: { modelId: id, name: 'Lebka', version: 2 },
    });
  });

  it('W7-B: a concurrent delete and ChapterModelsChanged never end with a deleted model whose use is recorded', async () => {
    const consumer = app.get(UsageConsumer);
    const service = app.get(ModelsService);
    let deletedRuns = 0;
    let refusedRuns = 0;
    for (let run = 0; run < 25; run++) {
      const m = await seedModel();
      const id = m._id.toHexString();
      const event = {
        eventId: `race-${run}`,
        type: 'ChapterModelsChanged',
        version: 1,
        occurredAt: new Date(),
        correlationId: 'c',
        aggregate: { type: 'chapter', id: `ch-race-${run}` },
        data: chapter(`ch-race-${run}`, [id], 1),
      };
      const consume = async () => {
        await new Promise((r) => setTimeout(r, run % 5));
        const session = appClient().startSession();
        try {
          await session.withTransaction(() => consumer.handle(event, session));
        } finally {
          await session.endSession();
        }
      };
      const [deleted] = await Promise.all([service.delete(m, 1), consume()]);
      const exists = (await models().countDocuments({ _id: m._id })) === 1;
      const recorded = await t.db.collection<UsageDocument>(USAGE_COLLECTION).findOne({ _id: `ch-race-${run}` });
      if (deleted.ok) {
        deletedRuns++;
        expect(exists).toBe(false);
        expect(recorded?.modelIds ?? []).not.toContain(id); // the invariant
      } else {
        refusedRuns++;
        expect(deleted.error.code).toBe('MODEL_IN_USE');
        expect(exists).toBe(true);
        expect(await usageOf(m._id)).toHaveLength(1);
      }
    }
    expect(deletedRuns + refusedRuns).toBe(25);
  });

  it('W7-B (sequential): once the use is recorded, the delete is refused', async () => {
    const m = await seedModel();
    const consumer = app.get(UsageConsumer);
    const session = appClient().startSession();
    await session.withTransaction(() =>
      consumer.handle(
        {
          eventId: 'seq-1',
          type: 'ChapterModelsChanged',
          version: 1,
          occurredAt: new Date(),
          correlationId: 'c',
          aggregate: { type: 'chapter', id: 'ch-seq' },
          data: chapter('ch-seq', [m._id.toHexString()], 1),
        },
        session,
      ),
    );
    await session.endSession();
    const result = await app.get(ModelsService).delete(m, 1);
    expect(result.ok).toBe(false);
    expect(await models().countDocuments({ _id: m._id })).toBe(1);
  });
});

// ------------------------------------------------------------------------------------------------------- downloads

describe('FILE-006 / FILE-007 / FILE-008 deleting a tree', () => {
  it('a failure of one file does not stop the others; invalid ids are skipped; the failed one is reported', async () => {
    const [a, b, c] = [new ObjectId(), new ObjectId(), new ObjectId()].map((o) => o.toHexString());
    const removed: string[] = [];
    const failed = await deleteFiles(t.db, [a!, 'not-an-object-id', b!, c!], async (_db, id) => {
      if (id.toHexString() === b) throw new Error('disk error');
      removed.push(id.toHexString());
      return true;
    });
    expect(failed).toEqual([b]);
    expect(removed).toEqual([a, c]);
  });
});

describe('downloadModelFile (FILE-014..019, R16)', () => {
  it('FILE-016 / FILE-017 / FILE-018 Content-Disposition', () => {
    const quote = contentDisposition('eviL"; download; x="a.glb');
    expect(quote.startsWith('attachment;')).toBe(true);
    expect(quote.split('"').length - 1).toBe(2);
    expect(quote).not.toContain('"; download');
    expect(contentDisposition('lebka-příčná.glb')).toContain("filename*=UTF-8''lebka-p%C5%99%C3%AD%C4%8Dn%C3%A1.glb");
    expect(contentDisposition(null)).toBe('attachment');
  });

  it('a client gone in the middle of a download: the source is closed', async () => {
    const { id, uploads: u } = await createModel();
    const source = stalledDownload();
    await leaveDownload(app, `/api/models/${id}/files/${u.m}`, await auth('alice-sub'), source);
  });

  it('serves a file of the model with type, length, ETag = SHA-256 and private immutable caching', async () => {
    const { id, uploads: u } = await createModel();
    const res = await http()
      .get(`/api/models/${id}/files/${u.m}`)
      .set(await auth('alice-sub'))
      .buffer(true)
      .parse((r, cb) => {
        const parts: Buffer[] = [];
        r.on('data', (c: Buffer) => parts.push(c));
        r.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body as Buffer, FILES['organ.glb'])).toBe(0);
    expect(res.headers['content-type']).toBe('model/gltf-binary');
    expect(res.headers['content-length']).toBe('64');
    expect(res.headers['etag']).toMatch(/^"[0-9a-f]{64}"$/);
    expect(res.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(res.headers['content-disposition']).toContain('organ.glb');
  });

  it('FILE-019: a file of another model through this model id is 404 and audited download/denied', async () => {
    const mine = await seedModel({ state: 'published' });
    const other = await seedModel({ name: 'Cizí', ownerId: 'dana-sub' });
    const before = log.lines().length;
    const res = await http()
      .get(`/api/models/${mine._id.toHexString()}/files/${other.fileIds[0]}`)
      .set(await auth('bart-sub', ['student']));
    expect(res.status).toBe(404);
    const audit = log
      .lines()
      .slice(before)
      .find((l) => l['event.action'] === 'download');
    expect(audit).toMatchObject({
      'event.outcome': 'denied',
      'mish.reason': 'FILE_NOT_IN_MODEL',
      'user.id': 'bart-sub',
    });
    // The other model's draft file through its own id is 404 for the student too (D7).
    expect(
      (
        await http()
          .get(`/api/models/${other._id.toHexString()}/files/${other.fileIds[0]}`)
          .set(await auth('bart-sub', ['student']))
      ).status,
    ).toBe(404);
  });

  it('FILE-014 an id that could leave the path is 400; FILE-015 / FILE-008 an unknown or non-ObjectId id is 404', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    expect(
      (
        await http()
          .get(`/api/models/${id}/files/..%2F..%2Fetc%2Fpasswd`)
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(400);
    expect(
      (
        await http()
          .get(`/api/models/${id}/files/${new ObjectId().toHexString()}`)
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(404);
    expect(
      (
        await http()
          .get(`/api/models/${id}/files/abc`)
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(404);
  });
});

// ------------------------------------------------------------------------------------------------------- public API

describe('public API for chapters (index.ts, AR-03)', () => {
  it('getPublishedModels: published and processed only, in order of ids, duplicates once', async () => {
    const api = app.get(ModelsPublicApi);
    const a = await seedModel({ name: 'A', state: 'published' });
    const b = await seedModel({ name: 'B', state: 'published', version: 3 });
    const draft = await seedModel({ name: 'D' });
    const ids = [b, draft, a, b].map((d) => d._id.toHexString());
    expect(await api.getPublishedModels([...ids, 'bad id', new ObjectId().toHexString()])).toEqual([
      { id: b._id.toHexString(), name: 'B', version: 3 },
      { id: a._id.toHexString(), name: 'A', version: 1 },
    ]);
  });

  it('getAreas: other textures only (FILE-011), any state; null for an unknown model', async () => {
    const api = app.get(ModelsPublicApi);
    const { id, doc } = await createModel();
    expect(await api.getAreas(id)).toEqual({ [doc.otherTextures[0]!.id]: doc.otherTextures[0]!.areas });
    expect(doc.otherTextures[0]!.areas.map((a) => a.color)).toEqual(['#aabbcc', '#00ff00']);
    expect(await api.getAreas(new ObjectId().toHexString())).toBeNull();
    expect(await api.getAreas('x/y')).toBeNull();
  });

  it('ModelAreaNames (AN-023): area id → name of one other texture, any state; null for an unknown model or texture', async () => {
    const names = app.get(ModelAreaNames);
    const { id, doc } = await createModel();
    const detail = doc.otherTextures[0]!;
    expect(await names.getAreaNames(id, detail.id)).toEqual(
      new Map([
        [detail.areas[0]!.areaId, 'Lalok'],
        [detail.areas[1]!.areaId, 'Krk'],
      ]),
    );
    // The main texture carries the picture, not areas (FILE-011).
    expect(await names.getAreaNames(id, doc.mainTexture!.id)).toBeNull();
    expect(await names.getAreaNames(id, 'nope')).toBeNull();
    expect(await names.getAreaNames(new ObjectId().toHexString(), detail.id)).toBeNull();
    expect(await names.getAreaNames('x/y', detail.id)).toBeNull();
  });

  it('findModelIdsByName: case- and diacritic-insensitive substring, any state, all of them', async () => {
    const api = app.get(ModelsPublicApi);
    const lebka = await seedModel({ name: 'Lebka příčná' });
    await seedModel({ name: 'Femur', state: 'published' });
    expect(await api.findModelIdsByName('PŘÍČ')).toEqual([lebka._id.toHexString()]);
    expect(await api.findModelIdsByName('pricna')).toEqual([lebka._id.toHexString()]);
    expect(await api.findModelIdsByName('  ')).toEqual([]);
    expect(await api.findModelIdsByName('(')).toEqual([]);
    await models().insertMany(
      Array.from({ length: 205 }, (_, i) => ({
        ...lebka,
        _id: new ObjectId(),
        name: `Kost ${i}`,
        nameKey: `kost ${i}`,
      })),
    );
    // #1020: a bound here would silently leave chapters out of `listChapters?modelName=`.
    expect(new Set(await api.findModelIdsByName('kost')).size).toBe(205);
  });

  it('getModelNames: existing models in any state; missing and invalid ids left out', async () => {
    const api = app.get(ModelsPublicApi);
    const a = await seedModel({ name: 'Koncept' });
    const names = await api.getModelNames([a._id.toHexString(), new ObjectId().toHexString(), 'bad']);
    expect([...names]).toEqual([[a._id.toHexString(), 'Koncept']]);
  });
});

// ------------------------------------------------------------------------------------------------------ cleanup AS-06

describe('orphan cleanup (AS-06, MOD-008)', () => {
  it('a crash between storing files and switching the model leaves only orphans, and the cleanup removes exactly them', async () => {
    const { id, doc } = await createModel();
    // Crash 1: replacement files uploaded and reserved, the process dies before the switch, the operation is lost.
    const replacement = await cleanUpload('alice-sub', 'new.glb', glb(80));
    await uploads().updateOne({ _id: new ObjectId(replacement) }, { $set: { modelId: id } });
    // Crash 2: a stream stored in GridFS but the upload document never written.
    const stray = await storeStream(t.db, Readable.from([glb(70)]), { ownerId: 'x', fileName: 'x.glb' }, MAX_BYTES);
    await gridFiles().updateOne({ _id: stray.id }, { $set: { uploadDate: new Date(Date.now() - 7 * 3600_000) } });
    // Crash 3: model deleted, its uploads not yet removed.
    const deleted = await seedModel();
    await models().deleteOne({ _id: deleted._id });
    // Crash 4: an old tree released after a switch (expiresAt 0), files not yet deleted.
    const released = await cleanUpload('alice-sub', 'old.glb', glb(90));
    await uploads().updateOne({ _id: new ObjectId(released) }, { $set: { expiresAt: new Date(0) } });
    // Not orphans: a fresh unused upload and the model's own files.
    const fresh = await cleanUpload('alice-sub', 'fresh.glb', glb(100));

    // The reserved replacement belongs to a live model: the model's next update releases it; the cleanup keeps it.
    const removed = await orphanCleanupTask().run({ db: t.db, signal: new AbortController().signal });
    expect(removed).toBe(3);
    const left = (await gridFiles().find().toArray()).map((f) => f._id.toHexString()).sort();
    expect(left).toEqual([...doc.fileIds, replacement, fresh].sort());
    expect(await uploads().countDocuments({ _id: new ObjectId(released) })).toBe(0);
    // Model intact.
    expect(
      (
        await http()
          .get(`/api/models/${id}/files/${doc.fileIds[0]}`)
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(200);
    // Idempotent.
    expect(await orphanCleanupTask().run({ db: t.db, signal: new AbortController().signal })).toBe(0);
  });

  it('expired unused uploads are removed, reserved ones never', async () => {
    const unused = await cleanUpload('alice-sub', 'organ.glb');
    await uploads().updateOne({ _id: new ObjectId(unused) }, { $set: { expiresAt: new Date(Date.now() - 1) } });
    const { doc } = await createModel();
    await uploads().updateMany({ modelId: doc._id.toHexString() }, { $set: { expiresAt: new Date(0) } });
    expect(await orphanCleanupTask().run({ db: t.db, signal: new AbortController().signal })).toBe(1);
    expect(await gridFiles().countDocuments({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })).toBe(4);
  });
});

// ------------------------------------------------------------------------------------------------- matrix (generated)

const MODEL_OPS = [
  'getModel',
  'getModelSummary',
  'downloadModelFile',
  'getModelUsage',
  'updateModel',
  'deleteModel',
  'publishModel',
  'unpublishModel',
  'changeModelOwner',
  'createModel',
  'uploadModelFile',
  'listModels',
  'listModelsByIds',
  'previewModelImpact',
  'uploadModelPicture',
  'downloadModelPicture',
];
const cases = MODEL_OPS.flatMap((op) =>
  cellCases(matrix, op, { complementary: [['published', 'draft']], writeStepConditions: ['not-in-use'] }),
);

/** Adds an older tree with one stored file to the model (as MOD-020 leaves it); returns the file id. */
async function retainedFile(modelId: string, fileName = 'old.glb'): Promise<string> {
  const stored = await storeStream(t.db, Readable.from([glb(72)]), { ownerId: 'x', fileName }, MAX_BYTES);
  const fileId = stored.id.toHexString();
  await uploads().insertOne({
    _id: stored.id,
    ownerId: 'alice-sub',
    key: `seed-${fileId}`,
    fileName,
    size: stored.size,
    sha256: stored.sha256,
    fileType: 'glb',
    state: 'retained',
    operationId: 'seed',
    created: new Date(),
    expiresAt: new Date(0),
    modelId,
  });
  await models().updateOne(
    { _id: new ObjectId(modelId) },
    {
      $push: {
        previousTrees: {
          version: 1,
          fileIds: [fileId],
          files: { id: fileId, name: fileName, senseType: 'MODEL', relatedFiles: [] },
          retainedAt: new Date(),
        },
      },
    },
  );
  return fileId;
}

async function callCase(c: CellCase) {
  const sub = `${c.role}-sub`;
  const facts = c.resource(sub);
  const cond = facts.conditions ?? {};
  const m = await seedModel({
    ownerId: facts.ownerId ?? null,
    state: cond['published'] === true ? 'published' : 'draft',
    usage: { chapters: cond['not-in-use'] === false ? [{ id: 'ch-1', name: 'Mozek', state: 'draft' }] : [] },
  });
  const id = m._id.toHexString();
  const headers = await auth(sub, [c.role]);
  switch (c.operationId) {
    case 'getModel':
      return { m, res: await http().get(`/api/models/${id}`).set(headers) };
    case 'getModelSummary':
      return { m, res: await http().get(`/api/models/${id}/summary`).set(headers) };
    case 'downloadModelFile': {
      if (cond['attempt-snapshot'] !== true)
        return { m, res: await http().get(`/api/models/${id}/files/${m.fileIds[0]}`).set(headers) };
      // FILE-028: a file of an older tree that the caller's attempt snapshot names (model.read-previous-tree).
      const older = await retainedFile(id);
      snapshots.files.add(`${sub} ${id} ${older}`);
      return { m, res: await http().get(`/api/models/${id}/files/${older}`).set(headers) };
    }
    case 'previewModelImpact': {
      const fileId = m.fileIds[0]!;
      await uploads().updateOne({ _id: new ObjectId(fileId) }, { $set: { ownerId: sub, modelId: null } });
      const res = await http()
        .post(`/api/models/${id}/impact`)
        .set(headers)
        .send({ files: { uploadId: fileId, fileSenseType: 'MODEL' } });
      return { m, res };
    }
    case 'getModelUsage':
      return { m, res: await http().get(`/api/models/${id}/usage`).set(headers) };
    case 'updateModel':
      return {
        m,
        res: await http()
          .put(`/api/models/${id}`)
          .set(headers)
          .set('Idempotency-Key', key())
          .send({ name: 'N', version: 1 }),
      };
    case 'deleteModel':
      return { m, res: await http().delete(`/api/models/${id}?version=1`).set(headers) };
    case 'publishModel':
      return { m, res: await http().post(`/api/models/${id}/publish`).set(headers).send({ version: 1 }) };
    case 'unpublishModel':
      return { m, res: await http().post(`/api/models/${id}/unpublish`).set(headers).send({ version: 1 }) };
    case 'changeModelOwner':
      return {
        m,
        res: await http().put(`/api/models/${id}/owner`).set(headers).send({ ownerId: 'dana-sub', version: 1 }),
      };
    case 'createModel': {
      const fileId = m.fileIds[0]!;
      await uploads().updateOne({ _id: new ObjectId(fileId) }, { $set: { ownerId: sub, modelId: null } });
      await models().deleteOne({ _id: m._id });
      const res = await http()
        .post('/api/models')
        .set(headers)
        .set('Idempotency-Key', key())
        .send({ name: 'N', files: { uploadId: fileId, fileSenseType: 'MODEL' } });
      return { m, res };
    }
    case 'uploadModelFile':
      return {
        m,
        res: await http()
          .post('/api/models/uploads')
          .set(headers)
          .set('Idempotency-Key', key())
          .attach('file', glb(), 'a.glb'),
      };
    case 'uploadModelPicture':
      return {
        m,
        res: await http().post('/api/models/pictures').set(headers).attach('file', makePng(780, 540), 'p.png'),
      };
    case 'downloadModelPicture': {
      // A picture as a save leaves it (pictures.test.ts covers how it gets there).
      const uploaded = await http()
        .post('/api/models/pictures')
        .set(await auth('alice-sub'))
        .attach('file', makePng(780, 540), 'p.png');
      const pictureId = uploaded.body.pictureId as string;
      await t.db
        .collection<ModelPictureDocument>(PICTURES_COLLECTION)
        .updateOne({ _id: pictureId }, { $set: { modelId: id } });
      await models().updateOne({ _id: m._id }, { $set: { picture: { id: pictureId, sha256: 'seed' } } });
      return { m, res: await http().get(`/api/models/${id}/pictures/${pictureId}`).set(headers) };
    }
    case 'listModels': {
      const res = await http().get('/api/models').set(headers);
      return { m, res, listed: (res.body.elements as { id: string }[] | undefined)?.some((e) => e.id === id) };
    }
    case 'listModelsByIds': {
      const res = await http().get(`/api/models/batch?ids=${id}`).set(headers);
      return { m, res, listed: Array.isArray(res.body) && (res.body as { id: string }[]).some((e) => e.id === id) };
    }
    default:
      throw new Error(`no request for ${c.operationId}`);
  }
}

describe('models: every matrix cell over HTTP (generated; student / teacher / dana / admin, D1, D2, D7)', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const { res, listed } = await callCase(c);
    if (c.shadowedBy !== undefined) {
      // Another action of the operation allows this caller anyway.
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    if (c.operationId === 'listModels' || c.operationId === 'listModelsByIds') {
      // Lists filter, they never answer 403 (README "výpisy nevracejí 403").
      expect(res.status).toBe(200);
      expect(listed, c.name).toBe(c.expected.allowed);
      return;
    }
    if (c.expected.allowed) {
      expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
      return;
    }
    expect(res.status, JSON.stringify(res.body)).toBe(c.expected.status);
    if (c.expected.status === 409) expect(res.body.code).toBe('MODEL_IN_USE');
  });

  it('anonymous is 401 on every route', async () => {
    const id = new ObjectId().toHexString();
    for (const [method, url] of [
      ['get', '/api/models'],
      ['post', '/api/models'],
      ['post', '/api/models/uploads'],
      ['get', `/api/models/batch?ids=${id}`],
      ['get', `/api/models/${id}`],
      ['put', `/api/models/${id}`],
      ['delete', `/api/models/${id}?version=1`],
      ['get', `/api/models/${id}/summary`],
      ['post', `/api/models/${id}/publish`],
      ['post', `/api/models/${id}/unpublish`],
      ['put', `/api/models/${id}/owner`],
      ['get', `/api/models/${id}/usage`],
      ['get', `/api/models/${id}/files/${id}`],
      ['post', `/api/models/${id}/impact`],
      ['post', '/api/models/pictures'],
      ['get', `/api/models/${id}/pictures/${id}`],
    ] as const)
      expect((await http()[method](url)).status, `${method} ${url}`).toBe(401);
  });

  it('the generated cases cover every model operation of the contract', () => {
    const contract = parse(fs.readFileSync(path.join(repoRoot, 'docs/api/model.yaml'), 'utf8')) as {
      paths: Record<string, Record<string, { operationId?: string; 'x-mish-status'?: string }>>;
    };
    // x-mish-status: planned = described ahead for a later item (ADR 0007), no route yet; that item adds it here.
    const ids = Object.values(contract.paths).flatMap((p) =>
      Object.values(p)
        .filter((o) => o['x-mish-status'] !== 'planned')
        .map((o) => o.operationId)
        .filter(Boolean),
    );
    expect([...ids].sort()).toEqual([...MODEL_OPS].sort());
    expect(new Set(cases.map((c) => c.operationId))).toEqual(new Set(MODEL_OPS));
  });
});

// ------------------------------------------------------------------------------------------- round 2 (DEVCR-M2-4)

const chunks = () => t.db.collection<{ files_id: ObjectId }>(`${FILES_BUCKET}.chunks`);
/** Chunks of an upload still running or cut: a stored file (a conversion of an earlier test may end late) has its document. */
const looseChunks = async () =>
  chunks().countDocuments({ files_id: { $nin: (await gridFiles().find().toArray()).map((f) => f._id) } });
const port = () => (app.getHttpServer().address() as { port: number }).port;

const PART_HEAD = partHead('a.glb');

/** An upload of a.glb that declares a body of `length` bytes and has sent the part head only. */
async function openUpload(length: number): Promise<ReturnType<typeof openMultipart>> {
  const headers = { ...(await auth('alice-sub')), 'Idempotency-Key': key() };
  const client = openMultipart(app, '/api/models/uploads', headers, length);
  client.write(PART_HEAD);
  return client;
}

/** Nothing of the cut upload is left, and the server is not stuck: the next upload works. */
async function expectNothingLeft(): Promise<void> {
  await expect.poll(looseChunks, { timeout: ciMs(10_000) }).toBe(0);
  expect(await gridFiles().countDocuments({ filename: 'a.glb' })).toBe(0);
  expect(await uploads().countDocuments()).toBe(0);
  vi.restoreAllMocks();
  await cleanUpload('alice-sub', 'organ.glb');
}

describe('a multipart body that ends early (#696)', () => {
  it('a part with another name: 400 REQUIRED, and the upload ends cleanly', async () => {
    const headers = { ...(await auth('alice-sub')), 'Idempotency-Key': key() };
    const body = Buffer.from('--lostboundary\r\nContent-Disposition: form-data; name="x"; filename="a.bin"\r\n\r\nabc');
    const res = await sendEndingEarly(app, '/api/models/uploads', headers, body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ code: 'REQUEST_INVALID', errors: [{ pointer: '/file', code: 'REQUIRED' }] });
    expect(res.uncaught).toEqual([]);
  });
});

describe('the parts of a model upload', () => {
  const file = (name: string, content: string, field = 'file') =>
    `${partHead(name).toString().replace('name="file"', `name="${field}"`)}${content}\r\n`;
  const field = (name: string) => `--lostboundary\r\nContent-Disposition: form-data; name="${name}"\r\n\r\nv\r\n`;
  const END = '--lostboundary--\r\n';
  const send = async (body: string) => {
    const headers = { ...(await auth('alice-sub')), 'Idempotency-Key': key() };
    return sendEndingEarly(app, '/api/models/uploads', headers, Buffer.from(body));
  };
  const refused = (pointer: string, code: string) => ({ code: 'REQUEST_INVALID', errors: [{ pointer, code }] });

  it('a second file and a field after the file are ignored', async () => {
    const res = await send(file('parts-1.csv', 'a;b') + field('extra') + file('parts-2.csv', 'c;d') + END);
    expect(res.status).toBe(202);
    expect((await uploads().find().toArray()).map((u) => u.fileName)).toEqual(['parts-1.csv']);
    expect(await gridFiles().countDocuments({ filename: 'parts-2.csv' })).toBe(0);
    await cleanUpload('alice-sub', 'organ.glb');
  });

  it('a storage error that is not the database going away: 400 UPLOAD_INTERRUPTED, nothing is kept', async () => {
    const real = Collection.prototype.insertOne;
    const broken = vi.spyOn(Collection.prototype, 'insertOne').mockImplementation(function (this: Collection, ...args) {
      if (`${this.collectionName}` === `${FILES_BUCKET}.chunks`) return Promise.reject(new Error('insert failed'));
      return real.apply(this, args);
    });
    try {
      const res = await send(file('parts.csv', 'a;b') + END);
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject(refused('/file', 'UPLOAD_INTERRUPTED'));
      expect(res.uncaught).toEqual([]);
    } finally {
      broken.mockRestore();
    }
    expect(await gridFiles().countDocuments({ filename: 'parts.csv' })).toBe(0);
  });

  it.each([
    ['a field before the file', field('extra') + file('parts.csv', 'a;b') + END, refused('/file', 'REQUIRED')],
    ['no part', END, refused('/file', 'REQUIRED')],
    ['another boundary', '--other\r\nabc\r\n--other--\r\n', refused('/file', 'MULTIPART_INVALID')],
    ['a body cut inside the file', file('parts.csv', 'a;b'), refused('/file', 'MULTIPART_INVALID')],
  ])('%s is refused and nothing is kept', async (_, body, problem) => {
    const res = await send(body);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject(problem);
    expect(res.uncaught).toEqual([]);
    await expect.poll(looseChunks, { timeout: ciMs(5_000) }).toBe(0);
    expect(await gridFiles().countDocuments({ filename: 'parts.csv' })).toBe(0);
  });

  it('a content type without a boundary is MULTIPART_INVALID', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/models/uploads')
      .set({ ...(await auth('alice-sub')), 'Idempotency-Key': key(), 'Content-Type': 'multipart/form-data' })
      .send('abc');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject(refused('', 'MULTIPART_INVALID'));
  });
});

describe('MAJOR-1: an aborted upload leaves no chunks (DEVCR P2, AS-06, T-B4-04)', () => {
  afterEach(() => vi.restoreAllMocks());

  const watch = (hooks?: Parameters<typeof watchUpload>[2]) => watchUpload(app.get(UploadsService), 'receive', hooks);

  it(
    'a client that aborts mid-upload: the partial file is deleted at once, no chunk stays',
    { timeout: ciMs(20_000) },
    async () => {
      const server = watch();
      // 1 MiB of a body of 4 MiB: the client is cut while the server waits for the rest.
      const client = await openUpload(4 * 1024 * 1024);
      client.write(Buffer.alloc(1024 * 1024, 7));
      await expect.poll(looseChunks, { timeout: ciMs(5_000) }).toBeGreaterThan(0);
      client.destroy();
      await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
      await expectNothingLeft();
    },
  );

  it(
    '#696: the connection closes when the whole body has arrived and is not yet read: the handler ends, no chunk stays',
    { timeout: ciMs(20_000) },
    async () => {
      const server = watch();
      const sent = Buffer.alloc(300 * 1024, 7);
      const client = await openUpload(PART_HEAD.length + sent.length + PART_END.length);
      client.write(sent);
      await expect.poll(looseChunks, { timeout: ciMs(5_000) }).toBeGreaterThan(0);
      // Part of the file is stored; the rest of the body arrives while the server does not read.
      stopReading(server.request()!);
      await loseUnreadBody(client, server, PART_END);
      await expectNothingLeft();
    },
  );

  it(
    '#696: the connection closes before the handler reads the body: the handler ends, no chunk stays',
    { timeout: ciMs(20_000) },
    async () => {
      const server = watch({ before: over });
      await loseBeforeRead(await openUpload(4 * 1024 * 1024), server, Buffer.alloc(1024, 7));
      await expectNothingLeft();
    },
  );

  it(
    '#696: the connection closes after the part ended and before the store answered: the file is deleted',
    { timeout: ciMs(20_000) },
    async () => {
      const server = watch();
      const hold = holdWrite(`${FILES_BUCKET}.files`);
      // The part ends at its boundary; the rest of the declared body never comes.
      const end = PART_END.subarray(0, PART_END.length - 4);
      const client = await openUpload(4 * 1024 * 1024);
      client.write(Buffer.concat([Buffer.alloc(600 * 1024, 7), end]));
      await hold.held;
      client.destroy();
      await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
      hold.release();
      await expect.poll(() => chunks().countDocuments(), { timeout: ciMs(5_000) }).toBe(0);
      await expect.poll(() => gridFiles().countDocuments(), { timeout: ciMs(5_000) }).toBe(0);
      await expectNothingLeft();
    },
  );

  it(
    '#696: the connection closes after the store answered and before the record is written: nothing is kept',
    { timeout: ciMs(20_000) },
    async () => {
      const server = watch();
      const hold = holdCall(app.get(OperationsService), 'start');
      const client = await openUpload(4 * 1024 * 1024);
      client.write(Buffer.concat([Buffer.alloc(600 * 1024, 7), PART_END.subarray(0, PART_END.length - 4)]));
      await hold.held;
      client.destroy();
      await over(server.request()!);
      hold.release();
      await expect.poll(server.ended, { timeout: ciMs(5_000) }).toBe(1);
      expect(await gridFiles().countDocuments()).toBe(0);
      expect(await ops().countDocuments()).toBe(0);
      await expectNothingLeft();
    },
  );

  it('the cleanup removes chunks without a file document once they are old, never young ones (an upload in progress)', async () => {
    const old = ObjectId.createFromTime(Math.floor(Date.now() / 1000) - 7 * 3600);
    const young = new ObjectId();
    await chunks().insertMany([
      { files_id: old, n: 0, data: Buffer.alloc(8) } as never,
      { files_id: old, n: 1, data: Buffer.alloc(8) } as never,
      { files_id: young, n: 0, data: Buffer.alloc(8) } as never,
    ]);
    const kept = await cleanUpload('alice-sub', 'organ.glb');
    const removed = await orphanCleanupTask().run({ db: t.db, signal: new AbortController().signal });
    expect(removed).toBe(1);
    expect(await chunks().countDocuments({ files_id: old })).toBe(0);
    expect(await chunks().countDocuments({ files_id: young })).toBe(1);
    expect(await chunks().countDocuments({ files_id: new ObjectId(kept) })).toBeGreaterThan(0);
  });

  it('an upload slower than MODEL_UPLOAD_MAX_DURATION_S is cut, so the cleanup threshold always exceeds any upload', () => {
    const options = modelsOptionsSchema.parse({});
    // IN_FLIGHT of the cleanup (6 h) must exceed the longest upload the app accepts.
    expect(options.MODEL_UPLOAD_MAX_DURATION_S * 1000).toBeLessThan(6 * 3600_000);
  });
});

describe('MINOR-1: the JSON body limit of /api/models (through configureApp)', () => {
  it('a description of 250 000 three-byte characters (MOD-017 worst case) passes; a larger body is 413', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const worst = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'x', description: '€'.repeat(250_000), files: { uploadId: m, fileSenseType: 'MODEL' } });
    expect(worst.status, JSON.stringify(worst.body).slice(0, 200)).toBe(202);
    const over = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'x', description: 'a'.repeat(1_100_000), files: { uploadId: m, fileSenseType: 'MODEL' } });
    expect(over.status).toBe(413);
  });

  it('a longer description than MOD-017 allows is refused by validation (400), not stored', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'x', description: 'a'.repeat(250_001), files: { uploadId: m, fileSenseType: 'MODEL' } });
    expect(res.status).toBe(400);
  });

  it('the JSON parser never reads a multipart upload: a 1.5 MiB file passes /api/models/uploads', async () => {
    await cleanUpload('alice-sub', 'big.glb', glb(1_500_000));
  });
});

describe('MINOR-2: a released old-tree upload is never reusable (DEVCR P4, K4)', () => {
  it('after a replacement the old uploads are released terminally; a new model cannot reserve them', async () => {
    const { id, uploads: old } = await createModel();
    const fresh = await cleanUpload('alice-sub', 'new.glb', glb(96));
    // Hold the post-switch deletion so the released state can be observed.
    const service = app.get(ModelProcessor) as unknown as { deleteReleased(db: unknown, ids: string[]): Promise<void> };
    const original = service.deleteReleased.bind(service);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    service.deleteReleased = async (db, ids) => {
      await held;
      return original(db, ids);
    };
    try {
      const put = await http()
        .put(`/api/models/${id}`)
        .set(await auth('alice-sub'))
        .set('Idempotency-Key', key())
        .send({ name: 'L', version: 1, files: { uploadId: fresh, fileSenseType: 'MODEL' } });
      await expect
        .poll(async () => (await uploads().findOne({ _id: new ObjectId(old.m) }))?.state, { timeout: ciMs(10_000) })
        .toBe('released');
      const reuse = await http()
        .post('/api/models')
        .set(await auth('alice-sub'))
        .set('Idempotency-Key', key())
        .send({ name: 'Reuse', files: { uploadId: old.m, fileSenseType: 'MODEL' } });
      expect(reuse.status).toBe(422);
      expect(reuse.body.errors[0].code).toBe('UPLOAD_UNKNOWN');
      release();
      expect((await settle(put.body.id)).state).toBe('succeeded');
    } finally {
      release();
      service.deleteReleased = original;
    }
    await expect.poll(async () => uploads().countDocuments({ _id: new ObjectId(old.m) })).toBe(0);
  });
});

describe('MINOR-3: a failed first processing keeps the usage invariant', () => {
  async function failingModel(withUsage: boolean) {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const tex = await cleanUpload('alice-sub', 'detail.jpg');
    const csv = await cleanUpload('alice-sub', 'detail.csv', Buffer.from('#ff0000;Head\ninvalid-row\n'));
    const doc = await seedModel({
      processingState: 'processing',
      files: null,
      fileIds: [],
      pending: {
        files: {
          uploadId: m,
          fileSenseType: 'MODEL',
          relatedFiles: [
            {
              uploadId: tex,
              fileSenseType: 'OTHER_TEXTURE',
              relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }],
            },
          ],
        },
        operationId: 'op-fail',
      },
      usage: { chapters: withUsage ? [{ id: 'ch-1', name: 'Mozek', state: 'draft' }] : [] },
    });
    await uploads().updateMany(
      { _id: { $in: [m, tex, csv].map((x) => new ObjectId(x)) } },
      { $set: { modelId: doc._id.toHexString() } },
    );
    const client = appClient();
    const service = app.get(ModelProcessor) as unknown as { process(ctx: unknown): Promise<unknown> };
    await expect(
      service.process({
        operationId: 'op-fail',
        payload: { modelId: doc._id.toHexString(), mode: 'create' },
        attempt: 1,
        signal: new AbortController().signal,
        client,
        db: client.db(),
        progress: async () => undefined,
        fence: async () => undefined,
        fail: async () => undefined,
      }),
    ).rejects.toThrow(/CSV_INVALID/);
    return { doc, uploadIds: [m, tex, csv] };
  }

  it('a model a chapter already uses is kept as a failed draft (no files, not publishable), its uploads released', async () => {
    const { doc, uploadIds } = await failingModel(true);
    const after = await models().findOne({ _id: doc._id });
    expect(after).toMatchObject({
      files: null,
      pending: null,
      processingState: 'processing',
      processingOperationId: 'op-fail',
    });
    expect(after?.usage.chapters).toHaveLength(1);
    expect(await outbox().countDocuments({ type: 'ModelDeleted' })).toBe(0);
    expect(await uploads().countDocuments({ _id: { $in: uploadIds.map((x) => new ObjectId(x)) }, modelId: null })).toBe(
      3,
    );
    const publish = await http()
      .post(`/api/models/${doc._id.toHexString()}/publish`)
      .set(await auth('alice-sub'))
      .send({ version: 1 });
    expect(publish.status).toBe(409);
  });

  it('an unused model is deleted with ModelDeleted', async () => {
    const { doc } = await failingModel(false);
    expect(await models().countDocuments({ _id: doc._id })).toBe(0);
    expect(await outbox().findOne({ type: 'ModelDeleted' })).toMatchObject({
      data: { modelId: doc._id.toHexString(), version: 2 },
    });
  });
});

describe('#733: listModels searches names by the folded key', () => {
  it('name, searchText and creatorName: without diacritics, any case and spacing, literally', async () => {
    const found = (await seedModel({ name: SEARCHED_NAME, creatorName: SEARCHED_NAME }))._id.toHexString();
    await seedModel({ name: 'Pánev', creatorName: 'Dana' });
    const list = async (query: Record<string, string>) => {
      const res = await http()
        .get('/api/models')
        .query(query)
        .set(await auth('alice-sub'));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return (res.body.elements as { id: string }[]).map((m) => m.id);
    };
    for (const param of ['name', 'searchText', 'creatorName']) {
      for (const q of HITS) expect(await list({ [param]: q }), `${param}=${q}`).toEqual([found]);
      for (const q of MISSES) expect(await list({ [param]: q }), `${param}=${q}`).toEqual([]);
      for (const q of EMPTY_AFTER_FOLDING) expect(await list({ [param]: q }), `${param}=${q}`).toHaveLength(2);
    }
    for (const q of HITS) expect(await app.get(ModelsPublicApi).findModelIdsByName(q), q).toEqual([found]);
  });
});

describe('DEVCR-M2-9 MINOR-3: listModels?creatorName is a case-insensitive part of the name (model.yaml)', () => {
  it('nováková, Alice and NOVÁKOVÁ find Alice’s model, not Dana’s; regex characters are literal', async () => {
    const a = (await seedModel({ name: 'A', creatorName: 'Alice Nováková' }))._id.toHexString();
    await seedModel({ name: 'D', creatorName: 'Dana Dvořáková' });
    const ids = async (creatorName: string) =>
      (
        (
          await http()
            .get('/api/models')
            .query({ creatorName })
            .set(await auth('alice-sub'))
        ).body.elements as { id: string }[]
      ).map((m) => m.id);
    expect(await ids('nováková')).toEqual([a]);
    expect(await ids('Alice')).toEqual([a]);
    expect(await ids('NOVÁKOVÁ')).toEqual([a]);
    expect(await ids('.*')).toEqual([]);
  });
});

describe('SRC-021 (#253): listModels?creatorId repeated', () => {
  it('SRC-021: several authors are an OR, an unknown one adds nothing, more than 20 is 400 naming creatorId', async () => {
    const a = (await seedModel({ name: 'A', creatorId: 'alice-sub' }))._id.toHexString();
    const d = (await seedModel({ name: 'D', creatorId: 'dana-sub' }))._id.toHexString();
    await seedModel({ name: 'X', creatorId: 'xena-sub' });
    const get = async (query: string) =>
      http()
        .get(`/api/models?sortBy=name&${query}`)
        .set(await auth('alice-sub'));
    const ids = async (query: string) => ((await get(query)).body.elements as { id: string }[]).map((m) => m.id);
    expect(await ids('creatorId=alice-sub')).toEqual([a]);
    expect(await ids('creatorId=alice-sub&creatorId=dana-sub&creatorId=nobody')).toEqual([a, d]);
    const refused = await get(Array.from({ length: 21 }, (_, i) => `creatorId=u${i}`).join('&'));
    expect(refused.status).toBe(400);
    expect(refused.body.errors[0]).toMatchObject({ parameter: 'creatorId' });
  });
});

describe('M3-3: listModels sorts by creatorName and finds authors without diacritics', () => {
  const idsOf = async (query: Record<string, string>) =>
    (
      (
        await http()
          .get('/api/models')
          .query(query)
          .set(await auth('alice-sub'))
      ).body.elements as { id: string }[]
    ).map((m) => m.id);

  it('MOD-LIST-creatorName: sortBy=creatorName orders by the author, accents and case ignored (was 400)', async () => {
    const d = (await seedModel({ name: 'D', creatorName: 'Dana Dvořáková' }))._id.toHexString();
    const c = (await seedModel({ name: 'C', creatorName: 'čeněk Černý' }))._id.toHexString();
    const a = (await seedModel({ name: 'A', creatorName: 'Alice Nováková' }))._id.toHexString();
    const response = await http()
      .get('/api/models')
      .query({ sortBy: 'creatorName', sortDir: 'asc' })
      .set(await auth('alice-sub'));
    expect(response.status).toBe(200);
    expect((response.body.elements as { id: string }[]).map((m) => m.id)).toEqual([a, c, d]);
    expect(await idsOf({ sortBy: 'creatorName', sortDir: 'desc' })).toEqual([d, c, a]);
  });

  it('sortBy=creatorName orders the authors without regard to diacritics and case', async () => {
    for (const name of AUTHORS) await seedModel({ name: 'M', creatorName: name });
    for (const sortDir of ['asc', 'desc']) {
      const res = await http()
        .get('/api/models')
        .query({ sortBy: 'creatorName', sortDir })
        .set(await auth('alice-sub'));
      const names = (res.body.elements as { creatorName: string }[]).map((e) => e.creatorName);
      expect(sortDir === 'asc' ? names : names.reverse()).toEqual(AUTHORS_ASCENDING);
    }
  });

  it('MOD-LIST-creatorName: "novakova" and "DVORAKOVA" find the authors with diacritics', async () => {
    const a = (await seedModel({ name: 'A', creatorName: 'Alice Nováková' }))._id.toHexString();
    const d = (await seedModel({ name: 'D', creatorName: 'Dana Dvořáková' }))._id.toHexString();
    expect(await idsOf({ creatorName: 'novakova' })).toEqual([a]);
    expect(await idsOf({ creatorName: 'DVORAKOVA' })).toEqual([d]);
    expect(await idsOf({ creatorName: 'dvořáková' })).toEqual([d]);
  });
});

describe('creatorName of a new model comes from the known users (M2-9)', () => {
  it('createModel stores the creator’s known display name; unknown → null', async () => {
    const users = t.db.collection<{ _id: string; name: string; nameKey: string; roles: string[]; lastSeen: Date }>(
      'users',
    );
    await users.deleteMany({});
    // Recorded moments ago (inside the 15-minute window, so this request does not rewrite it).
    await users.insertOne({
      _id: 'alice-sub',
      name: 'Alice Nováková',
      nameKey: 'alice novakova',
      roles: ['teacher'],
      lastSeen: new Date(),
    });
    const { doc } = await createModel('alice-sub', 'Femur');
    expect(doc.creatorName).toBe('Alice Nováková');
    expect(doc.creatorNameKey).toBe('alice novakova'); // M3-3: what the author filter and the sort read
    const spy = vi.spyOn(app.get(UsersPublicApi), 'displayNames').mockResolvedValue(new Map());
    try {
      const { doc: unknown } = await createModel('alice-sub', 'Pánev');
      expect(unknown.creatorName).toBeNull();
    } finally {
      spy.mockRestore();
      await users.deleteMany({});
    }
  });
});

describe('DEVCR-M2-9 MINOR-1: a control character in a model list query is 400, never 500', () => {
  it('listModels name / searchText with a NUL → 400 REQUEST_INVALID naming the parameter', async () => {
    for (const parameter of ['name', 'searchText']) {
      const res = await http()
        .get('/api/models')
        .query({ [parameter]: 'a\u0000b' })
        .set(await auth('alice-sub'));
      expect([parameter, res.status, res.body.code]).toEqual([parameter, 400, 'REQUEST_INVALID']);
    }
  });
});

describe('MINOR-4: guards without a test (DEVCR P8, K2, K10, K5)', () => {
  it('P8: a foreign upload still checking is 422 UPLOAD_UNKNOWN and its name never leaks', async () => {
    scanner.mode = 'unavailable';
    const res = await upload('dana-sub', 'secret-name.glb', glb());
    expect(res.status).toBe(202);
    const r = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'x', files: { uploadId: res.body.resource.id, fileSenseType: 'MODEL' } });
    expect(r.status).toBe(422);
    expect(r.body.errors[0].code).toBe('UPLOAD_UNKNOWN');
    expect(JSON.stringify(r.body)).not.toContain('secret-name');
  });

  it('K2: an areas CSV over 1 MiB is refused (FILE_TOO_LARGE, maxMegabytes 1) and deleted', async () => {
    const row = '#aabbcc;Lalok\n';
    const big = Buffer.from(row.repeat(Math.ceil((1024 * 1024 + 1) / row.length)));
    const res = await upload('alice-sub', 'big.csv', big);
    const op = await settle(res.body.id);
    expect(op.error).toMatchObject({ code: 'FILE_TOO_LARGE', params: { fileName: 'big.csv', maxMegabytes: 1 } });
    expect(await gridFiles().countDocuments()).toBe(0);
    await cleanUpload('alice-sub', 'ok.csv', Buffer.from(row.repeat(1000)));
  });

  it('K10: updateModel with files while a replacement is processing is 409 MODEL_PROCESSING', async () => {
    const n = await cleanUpload('alice-sub', 'n.glb', glb(90));
    const doc = await seedModel({
      pending: { files: { uploadId: n, fileSenseType: 'MODEL' }, operationId: 'op-busy' },
      processingState: 'processing',
    });
    const other = await cleanUpload('alice-sub', 'o.glb', glb(100));
    const before = log.lines().length;
    const res = await http()
      .put(`/api/models/${doc._id.toHexString()}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'L', version: 1, files: { uploadId: other, fileSenseType: 'MODEL' } });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('MODEL_PROCESSING');
    const audited = log
      .lines()
      .slice(before)
      .filter((l) => l['event.dataset'] === 'mish.audit');
    expect(audited.filter((l) => l['event.action'] === 'update')).toEqual([]);
  });

  it('K5: a file-check attempt that lost its lease does not mark the upload clean', async () => {
    const res = await upload('alice-sub', 'organ.glb', glb(), key());
    await settle(res.body.id);
    const id = new ObjectId(res.body.resource.id);
    await uploads().updateOne({ _id: id }, { $set: { state: 'checking' } });
    const client = appClient();
    const service = app.get(UploadsService) as unknown as { inspect(ctx: unknown): Promise<unknown> };
    await expect(
      service.inspect({
        operationId: 'op-stale',
        payload: { uploadId: id.toHexString() },
        attempt: 1,
        signal: new AbortController().signal,
        client,
        db: client.db(),
        progress: async () => undefined,
        fence: async () => {
          throw new Error('lease lost');
        },
      }),
    ).rejects.toThrow('lease lost');
    expect((await uploads().findOne({ _id: id }))?.state).toBe('checking');
  });
});

describe('NITs', () => {
  it('NIT 1: the last file-check attempt with clamd still down marks the upload failed (not checking for 24 h)', async () => {
    scanner.mode = 'unavailable';
    const { kinds } = app.get(QueueWorker) as unknown as {
      kinds: Map<string, { backoffBaseMs: number; scanRetry: object }>;
    };
    const registration = kinds.get('operation:file-check')!;
    const { backoffBaseMs, scanRetry } = registration;
    Object.assign(registration, {
      backoffBaseMs: 1,
      scanRetry: { maxAttempts: 12, backoffMaxMs: 1, windowMs: 60_000 },
    });
    let id: ObjectId;
    try {
      const res = await upload('alice-sub', 'organ.glb', glb(), key());
      id = new ObjectId(res.body.resource.id);
      expect((await settle(res.body.id, ciMs(20_000))).state).toBe('failed');
    } finally {
      Object.assign(registration, { backoffBaseMs, scanRetry });
    }
    expect((await uploads().findOne({ _id: id }))?.state).toBe('failed');
    // More attempts than the job's own ten, and then it ends.
    expect((await t.db.collection(JOBS_COLLECTION).findOne({ kind: 'operation:file-check' }))?.['attempts']).toBe(12);
    const create = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'x', files: { uploadId: id.toHexString(), fileSenseType: 'MODEL' } });
    expect(create.status).toBe(422);
  });

  it('NIT 2: deleting a model during a replacement also deletes the pending replacement file', async () => {
    const n = await cleanUpload('alice-sub', 'n.glb', glb(90));
    const doc = await seedModel({
      pending: { files: { uploadId: n, fileSenseType: 'MODEL' }, operationId: 'op-busy' },
      processingState: 'processing',
    });
    await uploads().updateOne({ _id: new ObjectId(n) }, { $set: { modelId: doc._id.toHexString() } });
    const del = await http()
      .delete(`/api/models/${doc._id.toHexString()}?version=1`)
      .set(await auth('alice-sub'));
    expect(del.status).toBe(204);
    expect(await gridFiles().countDocuments()).toBe(0);
    expect(await uploads().countDocuments()).toBe(0);
  });
});

// ------------------------------------------------------------------------------------------- round 3 (DEVCR-M2-4 R2)

describe('R2-MINOR-1: a model without files never becomes ready or publishable', () => {
  const failedDraft = () =>
    seedModel({
      processingState: 'processing',
      processingOperationId: 'op-fail',
      files: null,
      fileIds: [],
      pending: null,
      usage: { chapters: [{ id: 'ch-1', name: 'Mozek', state: 'draft' }] },
    });
  const put = async (id: string, files: unknown) =>
    http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'L', version: 1, files });

  it('R2-F: a failed draft whose replacement fails too stays failed (no files), publish is 409 MODEL_PROCESSING', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const tex = await cleanUpload('alice-sub', 'detail.jpg');
    const csv = await cleanUpload('alice-sub', 'detail.csv', Buffer.from('#ff0000;Head\ninvalid-row\n'));
    const doc = await failedDraft();
    const res = await put(doc._id.toHexString(), {
      uploadId: m,
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: tex, fileSenseType: 'OTHER_TEXTURE', relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }] },
      ],
    });
    const op = await settle(res.body.id);
    expect(op.error?.code).toBe('CSV_INVALID');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after).toMatchObject({
      files: null,
      pending: null,
      processingState: 'processing',
      processingOperationId: res.body.id,
    });
    const pub = await http()
      .post(`/api/models/${doc._id.toHexString()}/publish`)
      .set(await auth('alice-sub'))
      .send({ version: after.version });
    expect(pub.status).toBe(409);
    expect(pub.body.code).toBe('MODEL_PROCESSING');
  });

  it('publish refuses any model without files, whatever its processing state says', async () => {
    const doc = await seedModel({ files: null, fileIds: [], processingState: 'ready' });
    const pub = await http()
      .post(`/api/models/${doc._id.toHexString()}/publish`)
      .set(await auth('alice-sub'))
      .send({ version: 1 });
    expect(pub.status).toBe(409);
    expect(pub.body.code).toBe('MODEL_PROCESSING');
    expect((await models().findOne({ _id: doc._id }))?.state).toBe('draft');
  });

  it('M3c: a failed draft can get new files, and then it is ready and publishable', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const doc = await failedDraft();
    const res = await put(doc._id.toHexString(), { uploadId: m, fileSenseType: 'MODEL' });
    expect(res.status).toBe(202);
    expect((await settle(res.body.id)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after).toMatchObject({ processingState: 'ready', fileIds: [m] });
    const pub = await http()
      .post(`/api/models/${doc._id.toHexString()}/publish`)
      .set(await auth('alice-sub'))
      .send({ version: after.version });
    expect(pub.status).toBe(200);
  });
});

describe('R2-MINOR-2: the upload deadline cuts a trickling upload (DEVCR R2-DL)', () => {
  it('an upload slower than MODEL_UPLOAD_MAX_DURATION_S is cut and leaves no chunk', async () => {
    const options = app.get<{ MODEL_UPLOAD_MAX_DURATION_S: number }>(MODELS_OPTIONS);
    const saved = options.MODEL_UPLOAD_MAX_DURATION_S;
    options.MODEL_UPLOAD_MAX_DURATION_S = 2; // below the schema minimum, only to keep the test short
    try {
      const boundary = 'trickleboundary';
      const pre = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="slow.glb"\r\nContent-Type: application/octet-stream\r\n\r\n`,
      );
      const started = Date.now();
      let sawChunks = false;
      const closedAfter = await new Promise<number>((resolve) => {
        const req = http_.request({
          host: '127.0.0.1',
          port: port(),
          method: 'POST',
          path: '/api/models/uploads',
          headers: {
            ...{ Authorization: '' },
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Content-Length': String(pre.length + MAX_BYTES - 1000),
            'Idempotency-Key': key(),
          },
        });
        void auth('alice-sub').then((h) => {
          req.setHeader('Authorization', h.Authorization);
          req.write(pre);
          const block = Buffer.alloc(64 * 1024, 7);
          // 320 KiB/s: the whole 2 MiB would take ~6.5 s, far past the 2 s deadline.
          const timer = setInterval(() => {
            if (req.destroyed) return clearInterval(timer);
            req.write(block);
            void chunks()
              .countDocuments()
              .then((c) => (sawChunks ||= c > 0));
          }, 200);
          const done = () => {
            clearInterval(timer);
            resolve(Date.now() - started);
          };
          req.on('response', (r) => {
            r.resume();
            r.on('end', done);
          });
          req.on('error', done);
          req.on('close', done);
        });
      });
      expect(closedAfter).toBeGreaterThanOrEqual(1_800);
      expect(closedAfter).toBeLessThan(6_000);
      expect(sawChunks).toBe(true);
      await expect.poll(looseChunks, { timeout: ciMs(10_000) }).toBe(0);
      expect(await gridFiles().countDocuments({ filename: 'slow.glb' })).toBe(0);
      expect(await uploads().countDocuments()).toBe(0);
    } finally {
      options.MODEL_UPLOAD_MAX_DURATION_S = saved;
    }
  });

  it('the deadline timer is clamped: a duration over the timer range never fires at once', () => {
    expect(uploadDeadlineMs(3600)).toBe(3_600_000);
    expect(uploadDeadlineMs(10 ** 9)).toBe(2 ** 31 - 1);
  });
});

// ------------------------------------------------------------------------------- MOD-043 one colour, one area

describe('MOD-043: a colour belongs to one area of a texture', () => {
  const TWICE = Buffer.from('#00ff00;Krk\n#00FF00;Hrana\n');
  const refused = {
    code: 'CSV_COLOR_DUPLICATE',
    params: { fileName: 'detail2.csv', areas: '#00ff00 (Krk; Hrana)' },
  };

  it('createModel fails its operation and leaves no model; the same colour in two textures is fine', async () => {
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'X', files: await replacementTree('alice-sub', TWICE) });
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject(refused);
    expect(await models().countDocuments()).toBe(0);

    const files = await replacementTree('alice-sub', Buffer.from('#00ff00;Krk\n'));
    files.relatedFiles.push({
      uploadId: await cleanUpload('alice-sub', 'other.jpg', jpeg(5)),
      fileSenseType: 'OTHER_TEXTURE',
      relatedFiles: [
        {
          uploadId: await cleanUpload('alice-sub', 'other.csv', Buffer.from('#00ff00;Hrana\n')),
          fileSenseType: 'CSV_FILE',
        },
      ],
    });
    const two = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'X', files });
    expect((await settle(two.body.id)).state).toBe('succeeded');
  });

  it('updateModel with a new CSV fails and keeps the old files; the impact preview is 422', async () => {
    const { id, doc } = await createModel();
    const files = await replacementTree('alice-sub', TWICE);
    const preview = await http()
      .post(`/api/models/${id}/impact`)
      .set(await auth('alice-sub'))
      .send({ files });
    expect(preview.status).toBe(422);
    expect(preview.body).toMatchObject(refused);
    expectShape(PROBLEM, preview.body);
    const op = await replace(id, files, 1);
    expect(op.error).toMatchObject(refused);
    expect((await models().findOne({ _id: doc._id }))!.fileIds.sort()).toEqual([...doc.fileIds].sort());
  });

  it('a model stored with such a CSV is read and can be edited, with its files kept too', async () => {
    const { id, doc, uploads: kept } = await createModel();
    // As stored before the rule: the model's own CSV holds the colour twice.
    const chunks = t.db.collection(`${FILES_BUCKET}.chunks`);
    const data = Buffer.from('#00ff00;Krk\n#00ff00;Hrana\n');
    await chunks.updateOne({ files_id: new ObjectId(kept.csv) }, { $set: { data: new Binary(data) } });
    await gridFiles().updateOne({ _id: new ObjectId(kept.csv) }, { $set: { length: data.length } });
    const rename = await http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Jiný název', version: 1 });
    expect(rename.status, JSON.stringify(rename.body)).toBe(202);
    const op = await replace(
      id,
      {
        uploadId: kept.m,
        fileSenseType: 'MODEL',
        relatedFiles: [
          { uploadId: kept.main, fileSenseType: 'MAIN_TEXTURE' },
          {
            uploadId: kept.detail,
            name: 'Nový popisek',
            fileSenseType: 'OTHER_TEXTURE',
            relatedFiles: [{ uploadId: kept.csv, fileSenseType: 'CSV_FILE' }],
          },
        ],
      },
      2,
    );
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.otherTextures[0]!.areas.map((a) => a.name)).toEqual(['Krk']);
  });
});

// ------------------------------------------------------------------------------- V11-9 older trees and impact (#42)

const IMPACT = 'model.yaml#/components/schemas/ModelImpact';

/** Uploads a full replacement tree (new.glb → [main.jpg, detail.jpg → csv]) of `sub`; returns the input tree. */
async function replacementTree(
  sub = 'alice-sub',
  csv: Buffer = Buffer.from('#00ff00;Krk\n#123456;Nová\n'),
  detailName = 'detail2.jpg',
) {
  const [m, main, detail, areas] = [
    await cleanUpload(sub, 'new.glb', glb(96)),
    await cleanUpload(sub, 'main2.jpg', jpeg(3)),
    await cleanUpload(sub, detailName, jpeg(4)),
    await cleanUpload(sub, 'detail2.csv', csv),
  ];
  return {
    uploadId: m,
    fileSenseType: 'MODEL',
    relatedFiles: [
      { uploadId: main, fileSenseType: 'MAIN_TEXTURE' },
      {
        uploadId: detail,
        fileSenseType: 'OTHER_TEXTURE',
        relatedFiles: [{ uploadId: areas, fileSenseType: 'CSV_FILE' }],
      },
    ],
  };
}

/** PUT with files and waits for model-processing; returns the operation. */
async function replace(id: string, files: unknown, version: number, sub = 'alice-sub') {
  const res = await http()
    .put(`/api/models/${id}`)
    .set(await auth(sub))
    .set('Idempotency-Key', key())
    .send({ name: 'Lebka', version, files });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  return settle(res.body.id);
}

/** Publishes the model (version 1 → 2). */
async function setPublished(id: string) {
  const res = await http()
    .post(`/api/models/${id}/publish`)
    .set(await auth('alice-sub'))
    .send({ version: 1 });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
}

const usedByQuiz = (id: string) =>
  models().updateOne(
    { _id: new ObjectId(id) },
    { $set: { 'usage.quizzes': [{ id: 'qz-1', name: 'Lebka', state: 'published' }] } },
  );

const download = async (id: string, fileId: string, sub: string, roles: string[]) =>
  http()
    .get(`/api/models/${id}/files/${fileId}`)
    .set(await auth(sub, roles));

describe('V11-9: older trees of a model a quiz uses (MOD-020, MOD-021, FILE-028, R64)', () => {
  it('MOD-020: replacing the files of a model a quiz uses keeps the old tree in previousTrees, its uploads retained', async () => {
    const { id, doc } = await createModel();
    await usedByQuiz(id);
    const op = await replace(id, await replacementTree(), 1);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.fileIds.some((f) => doc.fileIds.includes(f))).toBe(false);
    expect(after.previousTrees).toHaveLength(1);
    expect(after.previousTrees![0]).toMatchObject({ version: 2, fileIds: doc.fileIds, files: doc.files });
    // The files stay stored and reserved for the model, never released (expiresAt is not the cleanup's business).
    expect(await gridFiles().countDocuments({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })).toBe(4);
    const kept = await uploads()
      .find({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })
      .toArray();
    expect(kept.map((u) => [u.state, u.modelId])).toEqual(doc.fileIds.map(() => ['retained', id]));
    // The response never names the older tree.
    const detail = await http()
      .get(`/api/models/${id}`)
      .set(await auth('alice-sub'));
    expect(JSON.stringify(detail.body)).not.toContain('previousTrees');
    for (const f of doc.fileIds) expect(JSON.stringify(detail.body)).not.toContain(f);
  });

  it('MOD-020: a model no quiz uses (a chapter only, or nothing) releases its old tree as before (MOD-008)', async () => {
    const { id, doc } = await createModel();
    await models().updateOne(
      { _id: doc._id },
      { $set: { 'usage.chapters': [{ id: 'ch-1', name: 'Mozek', state: 'draft' }] } },
    );
    expect((await replace(id, await replacementTree(), 1)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.previousTrees ?? []).toEqual([]);
    expect(await gridFiles().countDocuments({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })).toBe(0);
    expect(await uploads().countDocuments({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })).toBe(0);
  });

  it('MOD-020: a later replacement that fails keeps the older trees; a second retained replacement adds a second tree', async () => {
    const { id, doc } = await createModel();
    await usedByQuiz(id);
    expect((await replace(id, await replacementTree(), 1)).state).toBe('succeeded');
    const failed = await replace(id, await replacementTree('alice-sub', Buffer.from('#ff0000;Head\ninvalid-row\n')), 2);
    expect(failed.state).toBe('failed');
    expect(failed.error?.code).toBe('CSV_INVALID');
    const kept = await uploads()
      .find({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })
      .toArray();
    expect(kept.every((u) => u.modelId === id && u.state === 'retained')).toBe(true);
    const second = (await models().findOne({ _id: doc._id }))!;
    expect((await replace(id, await replacementTree(), second.version)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.previousTrees?.map((t) => t.fileIds)).toEqual([doc.fileIds, second.fileIds]);
  });

  it('FILE-028: bart, whose snapshot names the old file, downloads it after the replacement; erik gets 404 + audit', async () => {
    const { id, doc } = await createModel();
    await setPublished(id);
    await usedByQuiz(id);
    const old = doc.viewerFileId ?? doc.files!.id;
    snapshots.files.add(`bart-sub ${id} ${old}`);
    expect((await replace(id, await replacementTree(), 2)).state).toBe('succeeded');
    const ok = await download(id, old, 'bart-sub', ['student']);
    expect(ok.status).toBe(200);
    expect(ok.headers['cache-control']).toBe('private, max-age=31536000, immutable');
    expect(ok.headers['content-disposition']).toContain('organ.glb');
    const before = log.lines().length;
    expect((await download(id, old, 'erik-sub', ['student'])).status).toBe(404);
    expect(
      log
        .lines()
        .slice(before)
        .find((l) => l['event.action'] === 'download'),
    ).toMatchObject({ 'event.outcome': 'denied', 'mish.reason': 'FILE_NOT_IN_SNAPSHOT', 'user.id': 'erik-sub' });
    // The snapshot names one file, not the tree: another old file is 404 to bart too.
    const other = doc.fileIds.find((f) => f !== old)!;
    expect((await download(id, other, 'bart-sub', ['student'])).status).toBe(404);
  });

  it('FILE-028: a teacher (dana, not the owner) and an admin (carol, no teacher) download an older file without a snapshot', async () => {
    const { id } = await createModel();
    const older = await retainedFile(id);
    expect((await download(id, older, 'dana-sub', ['teacher'])).status).toBe(200);
    expect((await download(id, older, 'carol-sub', ['admin'])).status).toBe(200);
    expect(snapshots.calls.filter((c) => c.startsWith('dana-sub') || c.startsWith('carol-sub'))).toHaveLength(2);
  });

  it('FILE-028 (DEVCR NIT-1): a teacher or an admin gets 404 for a foreign file id through a model they may read', async () => {
    const mine = await seedModel({ state: 'published' });
    const other = await seedModel({ state: 'published', name: 'Cizí', ownerId: 'dana-sub' });
    const otherOlder = await retainedFile(other._id.toHexString());
    const staging = await cleanUpload('dana-sub', 'cizi-staging.glb', glb(91));
    const id = mine._id.toHexString();
    for (const [sub, roles] of [
      ['dana-sub', ['teacher']],
      ['carol-sub', ['admin']],
    ] as const)
      for (const foreign of [other.fileIds[0]!, otherOlder, staging])
        expect((await download(id, foreign, sub, [...roles])).status, `${sub} ${foreign}`).toBe(404);
  });

  it('FILE-028 (IDOR): a snapshot of model A opens the old file only through A; never through B, never a current file of B', async () => {
    const a = await seedModel({ state: 'published' });
    const b = await seedModel({ state: 'published', name: 'B' });
    const [aId, bId] = [a._id.toHexString(), b._id.toHexString()];
    const olderA = await retainedFile(aId);
    snapshots.files.add(`bart-sub ${aId} ${olderA}`);
    // Even a snapshot recorded for B does not make A's file B's.
    snapshots.files.add(`bart-sub ${bId} ${olderA}`);
    expect((await download(bId, olderA, 'bart-sub', ['student'])).status).toBe(404);
    expect((await download(aId, olderA, 'bart-sub', ['student'])).status).toBe(200);
    // The snapshot port is asked only for an older file of the model in the path.
    expect(snapshots.calls).toEqual([`bart-sub ${aId} ${olderA}`]);
    // A current file never consults it.
    expect((await download(bId, b.fileIds[0]!, 'bart-sub', ['student'])).status).toBe(200);
    expect(snapshots.calls).toHaveLength(1);
  });

  it('FILE-028 (D7): a student with a snapshot keeps the older file when the model goes back to draft; without one 404', async () => {
    const m = await seedModel({ state: 'draft' });
    const id = m._id.toHexString();
    const older = await retainedFile(id);
    snapshots.files.add(`bart-sub ${id} ${older}`);
    expect((await download(id, older, 'bart-sub', ['student'])).status).toBe(200);
    expect((await download(id, older, 'erik-sub', ['student'])).status).toBe(404);
    // The current file of the draft stays hidden from both (D7).
    expect((await download(id, m.fileIds[0]!, 'bart-sub', ['student'])).status).toBe(404);
  });

  it('MOD-021: the orphan cleanup never takes a retained older tree; deleting the model deletes every older tree', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    const trees = [await retainedFile(id, 'v1.glb'), await retainedFile(id, 'v2.glb')];
    expect(await orphanCleanupTask().run({ db: t.db, signal: new AbortController().signal })).toBe(0);
    expect(await gridFiles().countDocuments({ _id: { $in: trees.map((f) => new ObjectId(f)) } })).toBe(2);
    const res = await http()
      .delete(`/api/models/${id}?version=1`)
      .set(await auth('alice-sub'));
    expect(res.status).toBe(204);
    expect(await gridFiles().countDocuments({ _id: { $in: trees.map((f) => new ObjectId(f)) } })).toBe(0);
    expect(await uploads().countDocuments({ _id: { $in: trees.map((f) => new ObjectId(f)) } })).toBe(0);
  });

  it('MOD-021: a retained file whose upload lost its model reference is still deleted with the model', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    const older = await retainedFile(id);
    await uploads().updateOne({ _id: new ObjectId(older) }, { $set: { modelId: 'someone-else' } });
    expect(
      (
        await http()
          .delete(`/api/models/${id}?version=1`)
          .set(await auth('alice-sub'))
      ).status,
    ).toBe(204);
    expect(await gridFiles().countDocuments({ _id: new ObjectId(older) })).toBe(0);
  });
});

describe('PV-6: stable texture and area ids across a replacement (MOD-029…MOD-032, #231)', () => {
  const putWith = async (id: string, body: Record<string, unknown>) =>
    http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', version: 1, ...body });

  it('MOD-030: same file name pairs the texture; same colour or else the unique name keeps the area id', async () => {
    const { id, doc } = await createModel();
    const [lalok, krk] = doc.otherTextures[0]!.areas;
    // Lalok: recoloured, same name → kept by name; Krk: same colour, renamed → kept by colour; Nová: new.
    const files = await replacementTree(
      'alice-sub',
      Buffer.from('#ffffff;Lalok\n#00ff00;Krček\n#123456;Nová\n'),
      'detail.jpg',
    );
    expect((await replace(id, files, 1)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.mainTexture!.id).toBe(doc.mainTexture!.id);
    expect(after.otherTextures[0]!.id).toBe(doc.otherTextures[0]!.id);
    expect(after.otherTextures[0]!.textureFileId).toBe(files.relatedFiles[1]!.uploadId);
    expect(after.otherTextures[0]!.areas).toEqual([
      { areaId: lalok!.areaId, color: '#ffffff', name: 'Lalok' },
      { areaId: krk!.areaId, color: '#00ff00', name: 'Krček' },
      {
        areaId: expect.not.stringMatching(new RegExp(`^(${lalok!.areaId}|${krk!.areaId})$`)),
        color: '#123456',
        name: 'Nová',
      },
    ]);
    // no mapping was given: nothing audited as a relink
    expect(log.lines().some((l) => l['event.action'] === 'model.relink' && l['mish.entity.id'] === id)).toBe(false);
  });

  it('DEVCR MAJOR-1: a label rename of kept files keeps every id; a later re-upload pairs by the file name', async () => {
    const { id, doc, uploads } = await createModel();
    const detail = doc.otherTextures[0]!;
    const kept = (label: string) => ({
      uploadId: uploads.m,
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: uploads.main, fileSenseType: 'MAIN_TEXTURE' },
        {
          uploadId: uploads.detail,
          fileSenseType: 'OTHER_TEXTURE',
          name: label,
          relatedFiles: [{ uploadId: uploads.csv, fileSenseType: 'CSV_FILE' }],
        },
      ],
    });
    // The form sends the tree when only a label changed (sameAsStored compares names): the preview reports nothing…
    const preview = await http()
      .post(`/api/models/${id}/impact`)
      .set(await auth('alice-sub'))
      .send({ files: kept('Oblasti mozku') });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ removed: [], added: [] });
    // …and the replacement keeps the texture and area ids; only the label changes.
    expect((await replace(id, kept('Oblasti mozku'), 1)).state).toBe('succeeded');
    const renamed = (await models().findOne({ _id: doc._id }))!;
    expect(renamed.otherTextures[0]).toMatchObject({ id: detail.id, name: 'Oblasti mozku', areas: detail.areas });
    // The stored file name pairs by is for who may edit the model; the view whitelists the texture.
    const view = await http()
      .get(`/api/models/${id}`)
      .set(await auth('alice-sub'));
    expect(view.body.otherTextures[0].name).toBe('Oblasti mozku');
    expect(view.body.otherTextures[0].fileName).toBe('detail.jpg');
    // A re-upload of detail.jpg the form labels after its file name ("detail") pairs by the file name, not the label.
    const files = await replacementTree('alice-sub', Buffer.from('#AABBCC;Lalok\n#00ff00;Krk\n'), 'detail.jpg');
    (files.relatedFiles[1] as Record<string, unknown>).name = 'detail';
    expect((await replace(id, files, renamed.version)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.otherTextures[0]).toMatchObject({ id: detail.id, name: 'detail', areas: detail.areas });
  });

  it('MOD-031: areaMapping links a removed area to a new one of the same texture; audited as model.relink', async () => {
    const { id, doc } = await createModel();
    const lalok = doc.otherTextures[0]!.areas[0]!;
    // Lalok: another colour AND another name → no automatic pair; the teacher maps it to #FFFFFF.
    const files = await replacementTree('alice-sub', Buffer.from('#00ff00;Krk\n#ffffff;Přední lalok\n'), 'detail.jpg');
    const preview = await http()
      .post(`/api/models/${id}/impact`)
      .set(await auth('alice-sub'))
      .send({ files });
    expect(preview.body.removed).toEqual([
      { textureId: doc.otherTextures[0]!.id, areaId: lalok.areaId, name: 'Lalok' },
    ]);
    expect(preview.body.added).toEqual([
      { textureId: doc.otherTextures[0]!.id, color: '#ffffff', name: 'Přední lalok' },
    ]);
    const res = await putWith(id, { files, areaMapping: [{ fromAreaId: lalok.areaId, toColor: '#FFFFFF' }] });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect((await settle(res.body.id)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.otherTextures[0]!.areas.find((a) => a.color === '#ffffff')).toEqual({
      areaId: lalok.areaId,
      color: '#ffffff',
      name: 'Přední lalok',
    });
    expect(after.pending).toBeNull();
    const audit = log.lines().find((l) => l['event.action'] === 'model.relink' && l['mish.entity.id'] === id);
    expect(audit).toMatchObject({ 'event.dataset': 'mish.audit', 'event.outcome': 'success', 'user.id': 'alice-sub' });
  });

  it('PV-7 (MINOR-4): the preview with areaMapping counts the mapped area as kept; an invalid one is 422', async () => {
    const { id, doc } = await createModel();
    const detail = doc.otherTextures[0]!;
    const [lalok, krk] = detail.areas;
    quizQuestions.uses.set(id, [
      {
        quizId: 'qz-1',
        name: 'Lebka',
        questions: [{ questionId: 'q-1', number: 1, textureId: detail.id, areaId: lalok!.areaId }],
      },
    ]);
    // Lalok: another colour AND another name → removed unless mapped.
    const files = await replacementTree('alice-sub', Buffer.from('#00ff00;Krk\n#ffffff;Přední lalok\n'), 'detail.jpg');
    const preview = async (body: Record<string, unknown>) =>
      http()
        .post(`/api/models/${id}/impact`)
        .set(await auth('alice-sub'))
        .send({ files, ...body });
    const without = await preview({});
    expect(without.body.quizzes).toEqual([
      { quizId: 'qz-1', name: 'Lebka', questions: [{ questionId: 'q-1', number: 1, reason: 'AREA_REMOVED' }] },
    ]);
    expect(without.body.removed).toEqual([{ textureId: detail.id, areaId: lalok!.areaId, name: 'Lalok' }]);
    const mapped = await preview({ areaMapping: [{ fromAreaId: lalok!.areaId, toColor: '#FFFFFF' }] });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    expectShape(IMPACT, mapped.body);
    expect(mapped.body).toMatchObject({ quizzes: [], removed: [], added: [] });
    // the mapped area is relinked (new colour and name), like the processing will store it
    expect(mapped.body.relinked).toContainEqual({
      textureId: detail.id,
      areaId: lalok!.areaId,
      changes: ['color', 'name', 'texture'],
    });
    // the chapters port sees the mapped area under its old id
    expect(chapterLinks.seen.at(-1)!.after[detail.id]).toContainEqual({
      areaId: lalok!.areaId,
      color: '#ffffff',
      name: 'Přední lalok',
    });
    const bad = await preview({
      areaMapping: [
        { fromAreaId: krk!.areaId, toColor: '#ffffff' }, // Krk is kept, not removed
        { fromAreaId: lalok!.areaId, toColor: '#abcdef' }, // no such new area
      ],
    });
    expect(bad.status, JSON.stringify(bad.body)).toBe(422);
    expect(bad.body.errors).toEqual(
      [0, 1].map((i) => ({ pointer: `/areaMapping/${i}`, code: 'AREA_MAPPING_INVALID' })),
    );
    expect((await models().findOne({ _id: doc._id }))!.version).toBe(1);
  });

  it('MOD-031: an areaMapping that cannot apply is 422 AREA_MAPPING_INVALID per entry; nothing changes', async () => {
    const { id, doc } = await createModel();
    const other = await createModel('alice-sub', 'Jiný model');
    const [lalok, krk] = doc.otherTextures[0]!.areas;
    const files = await replacementTree('alice-sub', Buffer.from('#00ff00;Krk\n#ffffff;Přední lalok\n'), 'detail.jpg');
    const bad = await putWith(id, {
      files,
      areaMapping: [
        { fromAreaId: lalok!.areaId, toColor: '#00ff00' }, // the target is already Krk's (kept)
        { fromAreaId: krk!.areaId, toColor: '#ffffff' }, // Krk is kept, not removed
        { fromAreaId: other.doc.otherTextures[0]!.areas[0]!.areaId, toColor: '#ffffff' }, // another model's area
        { fromAreaId: lalok!.areaId, toColor: '#abcdef' }, // no such new area
      ],
    });
    expect(bad.status, JSON.stringify(bad.body)).toBe(422);
    expect(bad.body.errors).toEqual(
      [0, 1, 2, 3].map((i) => ({ pointer: `/areaMapping/${i}`, code: 'AREA_MAPPING_INVALID' })),
    );
    // a mapping without files has nothing to map to
    const noFiles = await putWith(id, { areaMapping: [{ fromAreaId: lalok!.areaId, toColor: '#ffffff' }] });
    expect(noFiles.status).toBe(422);
    expect(noFiles.body.errors).toEqual([{ pointer: '/areaMapping', code: 'AREA_MAPPING_INVALID' }]);
    // MOD-031: a texture without a pair (another file name) takes no mapping either
    const unpaired = await replacementTree('alice-sub', Buffer.from('#ffffff;Přední lalok\n'));
    const toUnpaired = await putWith(id, {
      files: unpaired,
      areaMapping: [{ fromAreaId: lalok!.areaId, toColor: '#ffffff' }],
    });
    expect(toUnpaired.status).toBe(422);
    expect((await models().findOne({ _id: doc._id }))!.version).toBe(1);
  });
});

describe('MOD-029: a picture renamed and replaced in one save (replacesUploadId)', () => {
  /** The tree of createModel with the areas picture swapped for `picture`, renamed "Svaly"; the areas file stays. */
  const swapped = (
    kept: Awaited<ReturnType<typeof createModel>>['uploads'],
    picture: string,
    extra: Record<string, unknown> = {},
  ) => ({
    uploadId: kept.m,
    fileSenseType: 'MODEL',
    relatedFiles: [
      { uploadId: kept.main, fileSenseType: 'MAIN_TEXTURE' },
      {
        uploadId: picture,
        fileSenseType: 'OTHER_TEXTURE',
        name: 'Svaly',
        relatedFiles: [{ uploadId: kept.csv, fileSenseType: 'CSV_FILE' }],
        ...extra,
      },
    ],
  });
  const impact = async (id: string, body: Record<string, unknown>) =>
    http()
      .post(`/api/models/${id}/impact`)
      .set(await auth('alice-sub'))
      .send(body);

  it('keeps the ids of the texture and its areas, in the preview and in the processing', async () => {
    const { id, doc, uploads: kept } = await createModel();
    const detail = doc.otherTextures[0]!;
    quizQuestions.uses.set(id, [
      {
        quizId: 'qz-1',
        name: 'Lebka',
        questions: [{ questionId: 'q-1', number: 1, textureId: detail.id, areaId: detail.areas[0]!.areaId }],
      },
    ]);
    const files = swapped(kept, await cleanUpload('alice-sub', 'Svaly.jpg', jpeg(9)), {
      replacesUploadId: kept.detail,
    });
    const preview = await impact(id, { files });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ quizzes: [], removed: [], added: [] });
    expect((await replace(id, files, 1)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.otherTextures[0]).toMatchObject({ id: detail.id, name: 'Svaly', areas: detail.areas });
    // The stored tree says nothing about the file that was replaced.
    expect(JSON.stringify(after.files)).not.toContain(kept.detail);
    expect(JSON.stringify(after.files)).not.toContain('replacesUploadId');
  });

  it('a repeated processing attempt pairs the same way', async () => {
    const { id, doc, uploads: kept } = await createModel();
    const detail = doc.otherTextures[0]!;
    const picture = await cleanUpload('alice-sub', 'Svaly.jpg', jpeg(9));
    await uploads().updateOne({ _id: new ObjectId(picture) }, { $set: { modelId: id } });
    // The state an accepted save leaves, without its job: each attempt is run here.
    await models().updateOne(
      { _id: doc._id },
      {
        $set: {
          processingState: 'processing',
          processingOperationId: 'op-again',
          pending: {
            files: swapped(kept, picture, { replacesUploadId: kept.detail }) as InputFileDesc,
            operationId: 'op-again',
          },
        },
      },
    );
    const service = app.get(ModelProcessor) as unknown as { process(ctx: unknown): Promise<unknown> };
    const lost = service.process({
      operationId: 'op-again',
      payload: { modelId: id, mode: 'replace' },
      attempt: 1,
      signal: new AbortController().signal,
      client: appClient(),
      db: appClient().db(),
      progress: async () => undefined,
      fence: async () => {
        throw new Error('lease lost');
      },
    });
    await expect(lost).rejects.toThrow('lease lost');
    await processAgain(id, 'op-again');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.otherTextures[0]).toMatchObject({ id: detail.id, name: 'Svaly', areas: detail.areas });
    // Once switched, a further run changes nothing.
    await expect(processAgain(id, 'op-again', 3)).rejects.toThrow();
    expect((await models().findOne({ _id: doc._id }))!.otherTextures).toEqual(after.otherTextures);
  });

  it('areaMapping applies to the areas of the replaced picture', async () => {
    const { id, doc, uploads: kept } = await createModel();
    const lalok = doc.otherTextures[0]!.areas[0]!;
    const csv = await cleanUpload('alice-sub', 'Svaly.csv', Buffer.from('#00ff00;Krk\n#ffffff;Přední lalok\n'));
    const files = swapped(kept, await cleanUpload('alice-sub', 'Svaly.jpg', jpeg(9)), {
      replacesUploadId: kept.detail,
      relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }],
    });
    const areaMapping = [{ fromAreaId: lalok.areaId, toColor: '#ffffff' }];
    expect((await impact(id, { files, areaMapping })).status).toBe(200);
    const res = await http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', version: 1, files, areaMapping });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect((await settle(res.body.id)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.otherTextures[0]!.areas.find((a) => a.color === '#ffffff')!.areaId).toBe(lalok.areaId);
  });

  it('refuses a file that cannot be replaced, naming the node; nothing changes', async () => {
    const { id, doc, uploads: kept } = await createModel();
    const other = await createModel('alice-sub', 'Jiný model');
    const picture = await cleanUpload('alice-sub', 'Svaly.jpg', jpeg(9));
    const second = await cleanUpload('alice-sub', 'Kosti.jpg', jpeg(8));
    const node = (uploadId: string, replacesUploadId: string) => ({
      uploadId,
      replacesUploadId,
      fileSenseType: 'OTHER_TEXTURE',
    });
    const tree = (...nodes: Record<string, unknown>[]) => ({
      uploadId: kept.m,
      fileSenseType: 'MODEL',
      relatedFiles: nodes,
    });
    const at = (i: number) => `/files/relatedFiles/${i}/replacesUploadId`;
    const cases: [unknown, string, string][] = [
      // not a texture of the current tree: the areas file, the model file, another model's picture, a new upload
      [tree(node(picture, kept.csv)), at(0), 'NOT_CURRENT_TEXTURE'],
      [tree(node(picture, kept.m)), at(0), 'NOT_CURRENT_TEXTURE'],
      [tree(node(picture, other.uploads.detail)), at(0), 'NOT_CURRENT_TEXTURE'],
      [tree(node(picture, second)), at(0), 'NOT_CURRENT_TEXTURE'],
      // the replaced picture stays in the tree
      [
        tree(node(picture, kept.detail), { uploadId: kept.detail, fileSenseType: 'OTHER_TEXTURE' }),
        at(0),
        'STILL_IN_TREE',
      ],
      // a kept file is not a new picture
      [tree(node(kept.detail, kept.main)), at(0), 'NOT_NEW'],
      // each file once
      [tree(node(picture, kept.detail), node(second, kept.detail)), at(1), 'REPEATED'],
      [tree(node(picture, kept.detail), node(picture, kept.main)), at(1), 'REPEATED'],
      // only a texture replaces
      [
        {
          ...tree(),
          relatedFiles: [
            {
              uploadId: kept.detail,
              fileSenseType: 'OTHER_TEXTURE',
              relatedFiles: [{ uploadId: kept.csv, fileSenseType: 'CSV_FILE', replacesUploadId: kept.main }],
            },
          ],
        },
        '/files/relatedFiles/0/relatedFiles/0/replacesUploadId',
        'NOT_TEXTURE',
      ],
    ];
    for (const [files, pointer, reason] of cases) {
      const res = await impact(id, { files });
      expect(res.status, JSON.stringify(res.body)).toBe(422);
      expect(res.body.errors, reason).toContainEqual({
        pointer,
        code: 'REPLACES_UPLOAD_INVALID',
        params: { reason },
      });
    }
    const saved = await http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', version: 1, files: cases[0]![0] });
    expect(saved.status, JSON.stringify(saved.body)).toBe(422);
    expect((await models().findOne({ _id: doc._id }))!.version).toBe(1);
  });

  it('a new model has no file to replace', async () => {
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({
        name: 'Nový',
        files: {
          uploadId: await cleanUpload('alice-sub', 'organ.glb'),
          fileSenseType: 'MODEL',
          relatedFiles: [
            {
              uploadId: await cleanUpload('alice-sub', 'main.jpg'),
              fileSenseType: 'MAIN_TEXTURE',
              replacesUploadId: new ObjectId().toHexString(),
            },
          ],
        },
      });
    expect(res.status, JSON.stringify(res.body)).toBe(422);
    expect(res.body.errors[0]).toMatchObject({ code: 'REPLACES_UPLOAD_INVALID' });
  });

  it('only who may edit the model gets the names of the uploaded pictures', async () => {
    const { id } = await createModel();
    await setPublished(id);
    const read = async (sub: string, roles: string[], url: string) => {
      const res = await http()
        .get(url)
        .set(await auth(sub, roles));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    for (const [sub, roles] of [
      ['alice-sub', ['teacher']],
      ['dana-sub', ['admin']],
    ] as const) {
      const view = await read(sub, [...roles], `/api/models/${id}`);
      expectShape(MODEL, view);
      expect(view.mainTexture.fileName).toBe('main.jpg');
      expect(view.otherTextures[0].fileName).toBe('detail.jpg');
    }
    for (const [sub, roles] of [
      ['bart-sub', ['student']],
      ['bob-sub', ['teacher']],
      // the owner without the role that edits
      ['alice-sub', ['student']],
    ] as const) {
      const view = await read(sub, [...roles], `/api/models/${id}`);
      for (const texture of [view.mainTexture, ...view.otherTextures])
        expect(texture, sub).not.toHaveProperty('fileName');
      const [batch] = await read(sub, [...roles], `/api/models/batch?ids=${id}`);
      expect(batch.otherTextures[0], sub).not.toHaveProperty('fileName');
    }
    const { elements } = await read('alice-sub', ['teacher'], '/api/models?size=100');
    for (const listed of elements) expect(listed.otherTextures[0] ?? {}).not.toHaveProperty('fileName');
  });
});

describe('V11-9: impact preview before a replacement (MOD-019, R63)', () => {
  const impact = async (id: string, files: unknown, sub = 'alice-sub', roles = ['teacher']) =>
    http()
      .post(`/api/models/${id}/impact`)
      .set(await auth(sub, roles))
      .send({ files });

  it('MOD-019: names the questions that lose their texture, by number and reason only; writes nothing', async () => {
    const { id, doc } = await createModel();
    const detail = doc.otherTextures[0]!;
    const lalok = detail.areas[0]!.areaId;
    quizQuestions.uses.set(id, [
      {
        quizId: 'qz-1',
        name: 'Lebka',
        questions: [
          { questionId: 'q-1', number: 1, textureId: detail.id, areaId: lalok },
          // Broken already (its texture is not in the model): not this replacement's doing.
          { questionId: 'q-2', number: 2, textureId: 'gone', areaId: lalok },
        ],
      },
      { quizId: 'qz-2', name: 'Bez dopadu', questions: [] },
    ]);
    chapterLinks.losses = [
      { chapterId: 'ch-1', name: null, links: 3 },
      { chapterId: 'ch-2', name: 'Nic', links: 0 },
    ];
    const files = await replacementTree();
    const res = await impact(id, files);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expectShape(IMPACT, res.body);
    // MOD-030: detail2.jpg has another name than detail.jpg, so the texture has no pair and goes, with its areas;
    // the primary texture pairs with the primary one (it has no areas).
    expect(res.body).toEqual({
      quizzes: [
        { quizId: 'qz-1', name: 'Lebka', questions: [{ questionId: 'q-1', number: 1, reason: 'TEXTURE_REMOVED' }] },
      ],
      chapters: [{ chapterId: 'ch-1', name: null, links: 3 }],
      relinked: [],
      removed: [
        { textureId: detail.id, areaId: lalok, name: 'Lalok' },
        { textureId: detail.id, areaId: detail.areas[1]!.areaId, name: 'Krk' },
      ],
      added: [],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/aabbcc/i);
    // The chapters port compares the current areas with the proposed ones (read from the uploads, not processed).
    expect(chapterLinks.seen).toEqual([
      {
        modelId: id,
        before: { [detail.id]: detail.areas },
        after: {
          'preview-1': [
            { areaId: 'preview-2', color: '#00ff00', name: 'Krk' },
            { areaId: 'preview-3', color: '#123456', name: 'Nová' },
          ],
        },
      },
    ]);
    // Nothing reserved, no operation, no new version.
    expect(await uploads().countDocuments({ _id: new ObjectId(files.uploadId), modelId: null })).toBe(1);
    expect((await models().findOne({ _id: doc._id }))?.version).toBe(1);
    expect(await ops().countDocuments({ kind: 'model-processing', 'resource.id': id })).toBe(1);
  });

  it('MOD-019: a replacement of a model no quiz or chapter uses gives empty lists', async () => {
    const { id } = await createModel();
    const res = await impact(id, await replacementTree());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ quizzes: [], chapters: [], relinked: [], removed: expect.any(Array), added: [] });
  });

  it(
    'MOD-019 (DEVCR MAJOR-1): one 1 MiB CSV under 64 × 64 nodes is read once; more than 64 distinct CSVs is 422',
    { timeout: ciMs(20_000) },
    async () => {
      const { id } = await createModel();
      const big = await cleanUpload('alice-sub', 'big.csv', Buffer.from('#a1b2c3;Oblast\n'.repeat(69_000)));
      const m = await cleanUpload('alice-sub', 'n.glb', glb(77));
      const textures = await Promise.all(
        Array.from({ length: 2 }, (_, i) => cleanUpload('alice-sub', `t${i}.jpg`, jpeg(10 + i))),
      );
      const node = (uploadId: string) => ({ uploadId, fileSenseType: 'CSV_FILE' });
      const tree = (csv: (t: number, c: number) => string, perTexture: number, count = 64) => ({
        uploadId: m,
        fileSenseType: 'MODEL',
        relatedFiles: Array.from({ length: count }, (_, t) => ({
          uploadId: textures[t % 2]!,
          fileSenseType: 'OTHER_TEXTURE',
          relatedFiles: Array.from({ length: perTexture }, (__, c) => node(csv(t, c))),
        })),
      });
      vi.mocked(readAll).mockClear();
      const { value: res, cpuMs } = await cpuMsOf(() =>
        impact(
          id,
          tree(() => big, 64),
        ),
      );
      expect(res.status, JSON.stringify(res.body).slice(0, 300)).toBe(200);
      expect(vi.mocked(readAll).mock.calls.map(([, file]) => file.toHexString())).toEqual([big]);
      // 4096 nodes of 1 MiB each were ~70 s before; the one read and parse take ~0.7 s of CPU locally. CPU time of this
      // thread, not wall-clock (#497): on the parallel CI run the wait for a core made the wall-clock miss its bound.
      expect(cpuMs).toBeLessThan(ciMs(5_000));
      // The work is bounded by distinct files: 65 distinct CSV ids are refused before any of them is read.
      const tooMany = await impact(
        id,
        tree(() => new ObjectId().toHexString(), 2),
      );
      expect(tooMany.status).toBe(422);
      expect(tooMany.body.errors).toEqual([{ pointer: '/files', code: 'CSV_FILE_COUNT', params: { max: 64 } }]);
    },
  );

  it('MOD-019: a file still checking is 409 FILE_SCAN_PENDING, a foreign upload 422 UPLOAD_UNKNOWN, a bad CSV 422 CSV_INVALID', async () => {
    const { id } = await createModel();
    const checking = await cleanUpload('alice-sub', 'late.glb', glb(88));
    await uploads().updateOne({ _id: new ObjectId(checking) }, { $set: { state: 'checking' } });
    const pending = await impact(id, { uploadId: checking, fileSenseType: 'MODEL' });
    expect([pending.status, pending.body.code]).toEqual([409, 'FILE_SCAN_PENDING']);
    const foreign = await cleanUpload('dana-sub', 'cizi.glb', glb(90));
    const unknown = await impact(id, { uploadId: foreign, fileSenseType: 'MODEL' });
    expect(unknown.status).toBe(422);
    expect(unknown.body.errors[0].code).toBe('UPLOAD_UNKNOWN');
    const bad = await impact(id, await replacementTree('alice-sub', Buffer.from('#ff0000;Head\ninvalid-row\n')));
    expect([bad.status, bad.body.code]).toEqual([422, 'CSV_INVALID']);
    expect(bad.body.params).toEqual({ fileName: 'detail2.csv', lines: [2] });
    expectShape(PROBLEM, bad.body);
  });

  it('MOD-019: dana (another teacher) 403, bart 403 ROLE_REQUIRED, carol (admin) may preview with her own uploads', async () => {
    const { id } = await createModel();
    const tree = { uploadId: await cleanUpload('dana-sub', 'd.glb', glb(70)), fileSenseType: 'MODEL' };
    expect((await impact(id, tree, 'dana-sub')).status).toBe(403);
    const student = await impact(id, tree, 'bart-sub', ['student']);
    expect([student.status, student.body.code]).toEqual([403, 'ROLE_REQUIRED']);
    const admin = { uploadId: await cleanUpload('carol-sub', 'c.glb', glb(71)), fileSenseType: 'MODEL' };
    expect((await impact(id, admin, 'carol-sub', ['admin'])).status).toBe(200);
  });
});

// ---------------------------------------------------------------- #262 a repeated or stale processing attempt

/** Runs model-processing directly, as the queue would run another attempt of `operationId`. */
async function processAgain(modelId: string, operationId: string, attempt = 2) {
  const service = app.get(ModelProcessor) as unknown as { process(ctx: unknown): Promise<unknown> };
  const client = appClient();
  return service.process({
    operationId,
    payload: { modelId, mode: 'replace' },
    attempt,
    signal: new AbortController().signal,
    client,
    db: client.db(),
    progress: async () => undefined,
    fence: async () => undefined,
    succeed: async () => undefined,
    fail: async () => undefined,
  });
}

/** `[id, modelId, state]` of the uploads, in the order of `ids`. */
const uploadStates = async (ids: readonly string[]) => {
  const docs = await uploads()
    .find({ _id: { $in: ids.map((i) => new ObjectId(i)) } })
    .toArray();
  const byId = new Map(docs.map((u) => [u._id.toHexString(), u]));
  return ids.map((i) => {
    const u = byId.get(i);
    return u === undefined ? [i, 'gone', 'gone'] : [i, u.modelId, u.state];
  });
};

/** The orphan cleanup a year from now: every upload no model holds is past its expiresAt by then. */
const cleanupLater = () =>
  orphanCleanupTask(() => new Date(Date.now() + 365 * 86_400_000)).run({
    db: t.db,
    signal: new AbortController().signal,
  });

describe('#262: a repeated or stale model-processing attempt never releases the files of the model', () => {
  it('a retry of an attempt whose switch committed keeps the current tree and the older trees (MOD-020, FILE-028)', async () => {
    const { id, doc } = await createModel();
    await setPublished(id);
    await usedByQuiz(id);
    const op = await replace(id, await replacementTree(), 2);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    const switched = (await models().findOne({ _id: doc._id }))!;
    const held = [...switched.fileIds, ...doc.fileIds];
    expect(switched.previousTrees?.[0]?.fileIds).toEqual(doc.fileIds);
    const before = await uploadStates(held);

    // The queue runs the operation again (a crash, a lost lease or an error after the switch): pending is null now.
    await expect(processAgain(id, op._id)).rejects.toThrow();

    expect(await uploadStates(held)).toEqual(before);
    expect(before.every(([, modelId]) => modelId === id)).toBe(true);
    await cleanupLater();
    expect(await gridFiles().countDocuments({ _id: { $in: held.map((f) => new ObjectId(f)) } })).toBe(held.length);
    expect((await download(id, switched.files!.id, 'bart-sub', ['student'])).status).toBe(200);
    expect(await models().findOne({ _id: doc._id })).toMatchObject({ fileIds: switched.fileIds, pending: null });
  });

  it('a stale attempt of an older operation keeps the files of the replacement now pending and of the current tree', async () => {
    const { id, doc } = await createModel();
    const fresh = await cleanUpload('alice-sub', 'new.glb', glb(96));
    // A newer replacement is pending: its upload is reserved for the model (as updateModel does).
    await uploads().updateOne({ _id: new ObjectId(fresh) }, { $set: { modelId: id } });
    await models().updateOne(
      { _id: doc._id },
      {
        $set: {
          processingState: 'processing',
          processingOperationId: 'op-newer',
          pending: { files: { uploadId: fresh, fileSenseType: 'MODEL' }, operationId: 'op-newer' },
        },
      },
    );
    const held = [...doc.fileIds, fresh];
    const before = await uploadStates(held);

    await expect(processAgain(id, 'op-older')).rejects.toThrow();

    expect(await uploadStates(held)).toEqual(before);
    expect(before.every(([, modelId]) => modelId === id)).toBe(true);
  });

  it('an attempt whose fenced switch finds another operation pending keeps that replacement and the current tree', async () => {
    const { id, doc } = await createModel();
    const [mine, newer] = [
      await cleanUpload('alice-sub', 'mine.glb', glb(80)),
      await cleanUpload('alice-sub', 'newer.glb', glb(88)),
    ];
    await uploads().updateOne({ _id: new ObjectId(mine) }, { $set: { modelId: id } });
    await models().updateOne(
      { _id: doc._id },
      { $set: { pending: { files: { uploadId: mine, fileSenseType: 'MODEL' }, operationId: 'op-mine' } } },
    );
    const service = app.get(ModelProcessor) as unknown as { process(ctx: unknown): Promise<unknown> };
    const client = appClient();
    // Between this attempt's read and its switch, `pending` changes hands (defence in depth: the lease should
    // prevent it) and the newer replacement reserves its upload.
    const fence = async () => {
      await uploads().updateOne({ _id: new ObjectId(newer) }, { $set: { modelId: id } });
      await models().updateOne(
        { _id: doc._id },
        { $set: { pending: { files: { uploadId: newer, fileSenseType: 'MODEL' }, operationId: 'op-newer' } } },
      );
    };
    await expect(
      service.process({
        operationId: 'op-mine',
        payload: { modelId: id, mode: 'replace' },
        attempt: 1,
        signal: new AbortController().signal,
        client,
        db: client.db(),
        progress: async () => undefined,
        fence,
      }),
    ).rejects.toThrow();
    expect((await uploadStates([...doc.fileIds, newer])).every(([, modelId]) => modelId === id)).toBe(true);
    expect(await models().findOne({ _id: doc._id })).toMatchObject({ fileIds: doc.fileIds });
  });

  it('an attempt for a model deleted meanwhile still gives its reserved uploads back (unchanged)', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const gone = new ObjectId().toHexString();
    await uploads().updateOne({ _id: new ObjectId(m) }, { $set: { modelId: gone } });
    await expect(processAgain(gone, 'op-gone', 1)).rejects.toThrow();
    expect(await uploadStates([m])).toEqual([[m, null, 'clean']]);
  });

  it('a failure while deleting the released old tree after the switch neither fails nor repeats the processing', async () => {
    const { id, doc } = await createModel();
    await setPublished(id);
    const service = app.get(ModelProcessor) as unknown as { deleteReleased(db: unknown, ids: string[]): Promise<void> };
    const original = service.deleteReleased.bind(service);
    let calls = 0;
    service.deleteReleased = async () => {
      calls++;
      throw new Error('transient: connection reset');
    };
    let op: OperationDocument;
    try {
      op = await replace(id, await replacementTree(), 2);
    } finally {
      service.deleteReleased = original;
    }
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    expect(calls).toBe(1);
    // The operation succeeds with the switch, before the handler returns: only the job shows a failure after it.
    await app.get(QueueWorker).idle();
    const jobs = t.db.collection<{ _id: string; state: string }>(JOBS_COLLECTION);
    expect(await jobs.findOne({ _id: op._id })).toMatchObject({ state: 'succeeded', attempts: 1, failures: [] });
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.fileIds.some((f) => doc.fileIds.includes(f))).toBe(false);
    expect((await uploadStates(after.fileIds)).every(([, modelId]) => modelId === id)).toBe(true);
    // The released old tree is the cleanup's (AS-06); the current tree stays.
    await cleanupLater();
    expect(await gridFiles().countDocuments({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })).toBe(0);
    expect(await gridFiles().countDocuments({ _id: { $in: after.fileIds.map((f) => new ObjectId(f)) } })).toBe(
      after.fileIds.length,
    );
    expect((await download(id, after.files!.id, 'bart-sub', ['student'])).status).toBe(200);
  });
});

describe('the model-processing job as the queue runs it (#541)', () => {
  const jobOwner = () =>
    app.get(ModelProcessor) as unknown as { snapshots: unknown; process(ctx: unknown): Promise<unknown> };

  it('is not cancellable, gets three attempts and reports its four steps in order', async () => {
    const kinds = (app.get(OperationsService) as unknown as { kinds: Map<string, object> }).kinds;
    expect(kinds.get('model-processing')).toMatchObject({ cancellable: false, maxAttempts: 3 });
    const { id, doc } = await createModel();
    const steps: unknown[][] = [];
    const client = appClient();
    await models().updateOne(
      { _id: doc._id },
      { $set: { pending: { files: { uploadId: doc.files!.id, fileSenseType: 'MODEL' }, operationId: 'op-steps' } } },
    );
    await jobOwner().process({
      operationId: 'op-steps',
      payload: { modelId: id, mode: 'replace' },
      attempt: 1,
      signal: new AbortController().signal,
      client,
      db: client.db(),
      progress: async (...step: unknown[]) => void steps.push(step),
      fence: async () => undefined,
      succeed: async () => undefined,
    });
    expect(steps).toEqual([
      [10, 'CSV'],
      [60, 'TEXTURES'],
      [70, 'CONVERT'],
      [90, 'SAVE'],
    ]);
  });

  it('without the assessment port a replacement keeps the old tree (fail closed)', async () => {
    const { id, doc } = await createModel();
    const service = jobOwner();
    const port = service.snapshots;
    service.snapshots = undefined;
    try {
      const op = await replace(id, await replacementTree(), 1);
      expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    } finally {
      service.snapshots = port;
    }
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.previousTrees?.map((tree) => tree.fileIds)).toEqual([doc.fileIds]);
    expect(
      (await uploadStates(doc.fileIds)).every(([, modelId, state]) => modelId === id && state === 'retained'),
    ).toBe(true);
  });

  it('a model deleted between the read and the switch gives its uploads back and switches nothing', async () => {
    const m = await cleanUpload('alice-sub', 'organ.glb');
    const doc = await seedModel({
      processingState: 'processing',
      files: null,
      fileIds: [],
      pending: { files: { uploadId: m, fileSenseType: 'MODEL' }, operationId: 'op-deleted' },
    });
    await uploads().updateOne({ _id: new ObjectId(m) }, { $set: { modelId: doc._id.toHexString() } });
    const client = appClient();
    await expect(
      jobOwner().process({
        operationId: 'op-deleted',
        payload: { modelId: doc._id.toHexString(), mode: 'create' },
        attempt: 1,
        signal: new AbortController().signal,
        client,
        db: client.db(),
        progress: async () => undefined,
        fence: async () => void (await models().deleteOne({ _id: doc._id })),
      }),
    ).rejects.toThrow(/NOT_FOUND/);
    expect(await uploadStates([m])).toEqual([[m, null, 'clean']]);
    expect(await outbox().countDocuments({ type: 'ModelChanged' })).toBe(0);
  });
});

// ---------------------------------------------------------------- MOD-022 kept files of the current tree (#244)

describe('MOD-022: a replacement may keep files of the current tree (#244)', () => {
  /** The current tree of `createModel` with one more other texture (no CSV); names stored ids only, plus `extra`. */
  const keptTree = (u: { m: string; main: string; detail: string; csv: string }, extra: unknown[] = []) => ({
    uploadId: u.m,
    fileSenseType: 'MODEL',
    relatedFiles: [
      { uploadId: u.main, fileSenseType: 'MAIN_TEXTURE' },
      {
        uploadId: u.detail,
        fileSenseType: 'OTHER_TEXTURE',
        relatedFiles: [{ uploadId: u.csv, fileSenseType: 'CSV_FILE' }],
      },
      ...extra,
    ],
  });

  it('MOD-022: one texture added to an existing model without uploading the model file again', async () => {
    const { id, doc, uploads: u } = await createModel();
    const added = await cleanUpload('alice-sub', 'third.jpg', jpeg(7));
    const op = await replace(id, keptTree(u, [{ uploadId: added, fileSenseType: 'OTHER_TEXTURE', name: 'Třetí' }]), 1);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    for (const kept of Object.values(u)) expect(after.fileIds).toContain(kept);
    expect(after.fileIds).toContain(added);
    expect(after.otherTextures.map((t) => t.name)).toContain('Třetí');
    // The kept files stay stored, the model's, and download as before; nothing of them was released.
    for (const kept of Object.values(u)) {
      expect(await gridFiles().findOne({ _id: new ObjectId(kept) })).not.toBeNull();
      expect(await uploads().findOne({ _id: new ObjectId(kept) })).toMatchObject({ modelId: id, state: 'clean' });
    }
    expect((await download(id, u.m, 'alice-sub', ['teacher'])).status).toBe(200);
  });

  it('MOD-022: the main texture can be swapped by roles alone (the kept other texture becomes the main one)', async () => {
    const { id, doc, uploads: u } = await createModel();
    const tree = {
      uploadId: u.m,
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: u.detail, fileSenseType: 'MAIN_TEXTURE' },
        { uploadId: u.main, fileSenseType: 'OTHER_TEXTURE' },
      ],
    };
    expect((await replace(id, tree, 1)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.mainTexture?.textureFileId).toBe(u.detail);
    // The CSV the tree no longer names is released and deleted (MOD-008), the rest stays.
    expect(await gridFiles().findOne({ _id: new ObjectId(u.csv) })).toBeNull();
    expect(await gridFiles().findOne({ _id: new ObjectId(u.main) })).not.toBeNull();
  });

  it('MOD-022: an admin keeps the files of a teacher model (uploaded by the owner, not by the admin)', async () => {
    const { id, uploads: u } = await createModel();
    const added = await cleanUpload('carol-sub', 'admin.jpg', jpeg(9));
    const res = await http()
      .put(`/api/models/${id}`)
      .set(await auth('carol-sub', ['admin']))
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', version: 1, files: keptTree(u, [{ uploadId: added, fileSenseType: 'OTHER_TEXTURE' }]) });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
  });

  it('MOD-022: a file of another model, of an older tree only, or the converted GLB is 422 UPLOAD_UNKNOWN', async () => {
    const { id, doc, uploads: u } = await createModel();
    const other = await createModel('alice-sub', 'Jiný');
    const put = async (files: unknown, version: number) =>
      http()
        .put(`/api/models/${id}`)
        .set(await auth('alice-sub'))
        .set('Idempotency-Key', key())
        .send({ name: 'Lebka', version, files });
    // Another model's current file.
    const foreign = await put(keptTree(u, [{ uploadId: other.uploads.detail, fileSenseType: 'OTHER_TEXTURE' }]), 1);
    expect([foreign.status, foreign.body.errors?.[0]?.code]).toEqual([422, 'UPLOAD_UNKNOWN']);
    // The converted GLB (a derived file of the current tree, never a node).
    const viewer = await cleanUpload('alice-sub', 'viewer.glb', glb(55));
    await uploads().updateOne({ _id: new ObjectId(viewer) }, { $set: { modelId: id, state: 'derived' } });
    await models().updateOne({ _id: doc._id }, { $set: { viewerFileId: viewer }, $push: { fileIds: viewer } });
    const derived = await put({ uploadId: viewer, fileSenseType: 'MODEL' }, 1);
    expect([derived.status, derived.body.errors?.[0]?.code]).toEqual([422, 'UPLOAD_UNKNOWN']);
    // A file of an older tree only (MOD-020): after a retained replacement the old files are not current any more.
    await usedByQuiz(id);
    expect((await replace(id, await replacementTree(), 1)).state).toBe('succeeded');
    const older = await put(keptTree(u), 2);
    expect([older.status, older.body.errors?.[0]?.code]).toEqual([422, 'UPLOAD_UNKNOWN']);
    // Nothing was reserved or changed by the refused requests.
    expect(await uploads().findOne({ _id: new ObjectId(other.uploads.detail) })).toMatchObject({ modelId: other.id });
  });

  it('MOD-022 + MOD-019: the impact preview reads kept CSVs too; an unchanged tree breaks nothing', async () => {
    const { id, uploads: u } = await createModel();
    const res = await http()
      .post(`/api/models/${id}/impact`)
      .set(await auth('alice-sub'))
      .send({ files: keptTree(u) });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // MOD-030: the same files pair one to one, nothing is relinked, removed or added
    expect(res.body).toEqual({ quizzes: [], chapters: [], relinked: [], removed: [], added: [] });
  });

  it('MOD-022 / MOD-020 / FILE-028: a kept file dropped later stays for the older tree that names it', async () => {
    const { id, doc, uploads: u } = await createModel();
    await usedByQuiz(id);
    // 1st replacement (quiz uses it): keeps the model file and the main texture, replaces the rest.
    const extra = await cleanUpload('alice-sub', 'extra.jpg', jpeg(11));
    const first = {
      uploadId: u.m,
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: u.main, fileSenseType: 'MAIN_TEXTURE' },
        { uploadId: extra, fileSenseType: 'OTHER_TEXTURE' },
      ],
    };
    expect((await replace(id, first, 1)).state).toBe('succeeded');
    const mid = (await models().findOne({ _id: doc._id }))!;
    // The older tree holds every file of its tree, the kept ones included.
    expect(mid.previousTrees?.[0]?.fileIds).toEqual(doc.fileIds);
    // The quiz stops using the model; the 2nd replacement drops the model file and the main texture.
    await models().updateOne({ _id: doc._id }, { $set: { 'usage.quizzes': [] } });
    const second = await replacementTree();
    expect((await replace(id, second, mid.version)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    // Still stored for the older tree's snapshots, retained (not released), downloadable by the teacher.
    for (const kept of [u.m, u.main]) {
      expect(after.fileIds).not.toContain(kept);
      expect(await gridFiles().findOne({ _id: new ObjectId(kept) })).not.toBeNull();
      expect(await uploads().findOne({ _id: new ObjectId(kept) })).toMatchObject({ modelId: id, state: 'retained' });
    }
    expect((await download(id, u.m, 'alice-sub', ['teacher'])).status).toBe(200);
    // The file only the 1st replacement added is released as before (no older tree names it).
    expect(await gridFiles().findOne({ _id: new ObjectId(extra) })).toBeNull();
  });

  it('#244: the stored tree carries the size of each file (model.yaml ModelFile.size)', async () => {
    const { id, doc } = await createModel();
    const detail = await http()
      .get(`/api/models/${id}`)
      .set(await auth('alice-sub'));
    expect(detail.status).toBe(200);
    const sizes: number[] = [];
    const walk = (n: { size?: number; relatedFiles?: unknown[] }) => {
      if (typeof n.size === 'number') sizes.push(n.size);
      for (const c of n.relatedFiles ?? []) walk(c as typeof n);
    };
    walk(detail.body.model);
    expect(sizes).toHaveLength(4);
    const upload = await uploads().findOne({ _id: new ObjectId(doc.files!.id) });
    expect(detail.body.model.size).toBe(upload!.size);
  });
});

// ---------------------------------------------------------------- MOD-023 no second conversion of a kept model file (#262)

describe('MOD-023: a kept model file is not converted again (#262)', () => {
  afterEach(() => vi.restoreAllMocks());
  const convert = () =>
    vi.spyOn(app.get(ModelConversion), 'convert').mockResolvedValue({ viewerFileId: null, warning: null });
  const tree = (u: { m: string; main: string; detail: string; csv: string }, extra: unknown[]) => ({
    uploadId: u.m,
    fileSenseType: 'MODEL',
    relatedFiles: [
      { uploadId: u.main, fileSenseType: 'MAIN_TEXTURE' },
      {
        uploadId: u.detail,
        fileSenseType: 'OTHER_TEXTURE',
        relatedFiles: [{ uploadId: u.csv, fileSenseType: 'CSV_FILE' }],
      },
      ...extra,
    ],
  });
  /** The model gets a converted GLB of its model file, as a finished conversion leaves it. */
  const withViewer = async (id: string) => {
    const viewer = await cleanUpload('alice-sub', 'viewer.glb', glb(55));
    await uploads().updateOne({ _id: new ObjectId(viewer) }, { $set: { modelId: id, state: 'derived' } });
    await models().updateOne(
      { _id: new ObjectId(id) },
      { $set: { viewerFileId: viewer, conversionWarning: null }, $push: { fileIds: viewer } },
    );
    return viewer;
  };

  it('MOD-023: a texture added to a model with a converted GLB keeps that GLB and does not convert', async () => {
    const { id, doc, uploads: u } = await createModel();
    const viewer = await withViewer(id);
    await usedByQuiz(id);
    const spy = convert();
    const added = await cleanUpload('alice-sub', 'third.jpg', jpeg(7));
    // The detail texture and its CSV are dropped, so the quiz-used model retains an older tree (MOD-020).
    const next = {
      uploadId: u.m,
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: u.main, fileSenseType: 'MAIN_TEXTURE' },
        { uploadId: added, fileSenseType: 'OTHER_TEXTURE' },
      ],
    };
    const op = await replace(id, next, 1);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    expect(spy).not.toHaveBeenCalled();
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.viewerFileId).toBe(viewer);
    expect(after.fileIds).toContain(viewer);
    // The older tree holds the one GLB, not a second one; no second derived file exists.
    expect(after.previousTrees).toHaveLength(1);
    expect(after.previousTrees?.[0]?.fileIds.filter((f) => f === viewer)).toHaveLength(1);
    expect(await uploads().countDocuments({ modelId: id, state: 'derived' })).toBe(1);
    expect(await gridFiles().findOne({ _id: new ObjectId(viewer) })).not.toBeNull();
  });

  it('MOD-023: a model whose last conversion changed nothing and warned of nothing is not converted again', async () => {
    const { id, doc, uploads: u } = await createModel();
    await models().updateOne({ _id: doc._id }, { $set: { viewerFileId: null, conversionWarning: null } });
    const spy = convert();
    const added = await cleanUpload('alice-sub', 'third.jpg', jpeg(7));
    expect((await replace(id, tree(u, [{ uploadId: added, fileSenseType: 'OTHER_TEXTURE' }]), 1)).state).toBe(
      'succeeded',
    );
    expect(spy).not.toHaveBeenCalled();
  });

  it('MOD-023: a failed earlier conversion (warning, no GLB) is tried again for a kept model file', async () => {
    const { id, doc, uploads: u } = await createModel();
    const warning = { code: 'MODEL_CONVERSION_FAILED', params: { reason: 'TIMEOUT', fileName: 'organ.glb' } } as const;
    await models().updateOne({ _id: doc._id }, { $set: { viewerFileId: null, conversionWarning: warning } });
    const spy = convert();
    const added = await cleanUpload('alice-sub', 'third.jpg', jpeg(7));
    expect((await replace(id, tree(u, [{ uploadId: added, fileSenseType: 'OTHER_TEXTURE' }]), 1)).state).toBe(
      'succeeded',
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await models().findOne({ _id: doc._id }))!.conversionWarning).toBeNull();
  });

  it('MOD-023: a replaced model file is converted again and the old GLB is released', async () => {
    const { id, doc } = await createModel();
    const viewer = await withViewer(id);
    const spy = convert();
    expect((await replace(id, await replacementTree(), 1)).state).toBe('succeeded');
    expect(spy).toHaveBeenCalledTimes(1);
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.viewerFileId).toBeNull();
    expect(after.fileIds).not.toContain(viewer);
    expect(await gridFiles().findOne({ _id: new ObjectId(viewer) })).toBeNull();
  });

  it('MOD-023: the kept GLB survives and the warning of a kept model file stays (no warning invented)', async () => {
    const { id, doc, uploads: u } = await createModel();
    const viewer = await withViewer(id);
    convert();
    const added = await cleanUpload('alice-sub', 'third.jpg', jpeg(7));
    expect((await replace(id, tree(u, [{ uploadId: added, fileSenseType: 'OTHER_TEXTURE' }]), 1)).state).toBe(
      'succeeded',
    );
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.conversionWarning ?? null).toBeNull();
    expect((await download(id, viewer, 'alice-sub', ['teacher'])).status).toBe(200);
  });
});

// ------------------------------------------------------- PV-2 older trees: kept for snapshots, released daily (#232)

/** A stored file with its upload document reserved for `modelId` in `state` (a seeded tree file). */
async function storedUpload(modelId: string, state: UploadDocument['state'], fileName: string, size = 72) {
  const stored = await storeStream(t.db, Readable.from([glb(size)]), { ownerId: 'x', fileName }, MAX_BYTES);
  await uploads().insertOne({
    _id: stored.id,
    ownerId: 'alice-sub',
    key: `seed-${stored.id.toHexString()}`,
    fileName,
    size: stored.size,
    sha256: stored.sha256,
    fileType: 'glb',
    state,
    operationId: 'seed',
    created: new Date(),
    expiresAt: new Date(0),
    modelId,
  });
  return stored.id.toHexString();
}

/** Appends an older tree naming `fileIds` (as MOD-020/MOD-026 leave it), retired `ageMs` ago. */
const pushTree = (modelId: string, fileIds: string[], ageMs = PREVIOUS_TREE_GRACE_MS + 3600_000, version = 1) =>
  models().updateOne(
    { _id: new ObjectId(modelId) },
    {
      $push: {
        previousTrees: {
          version,
          fileIds,
          files: { id: fileIds[0]!, name: 'old.glb', senseType: 'MODEL', relatedFiles: [] },
          retainedAt: new Date(Date.now() - ageMs),
        },
      },
    },
  );

/** Every older tree of the model retired more than the grace ago (the daily job may look at them). */
const ageTrees = (id: string) =>
  models().updateOne(
    { _id: new ObjectId(id) },
    { $set: { 'previousTrees.$[].retainedAt': new Date(Date.now() - PREVIOUS_TREE_GRACE_MS - 3600_000) } },
  );

/** What the queue hands the daily job: the worker's client and database, its signal and fence. */
const jobOf = (fence: PreviousTreesJob['fence'] = async () => undefined): PreviousTreesJob => ({
  db: appClient().db(),
  client: appClient(),
  signal: new AbortController().signal,
  fence,
});
const runCleanup = (job = jobOf()) => app.get(PreviousTreesCleanup).run(job);
const stored = async (ids: readonly string[]) =>
  gridFiles().countDocuments({ _id: { $in: ids.map((f) => new ObjectId(f)) } });

describe('PV-2: older trees kept for snapshots and released by the daily cleanup (MOD-026, MOD-027, MOD-028, R89)', () => {
  it('MOD-026: a model no quiz uses keeps its old tree when a result names one of its files (quiz deleted before)', async () => {
    const { id, doc } = await createModel();
    const old = doc.viewerFileId ?? doc.files!.id;
    // No quiz uses the model any more (deleted before the replacement), bart's result still names the old file.
    snapshots.files.add(`bart-sub ${id} ${old}`);
    expect((await replace(id, await replacementTree(), 1)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.previousTrees?.map((tr) => tr.fileIds)).toEqual([doc.fileIds]);
    expect(await stored(doc.fileIds)).toBe(4);
    const kept = await uploads()
      .find({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })
      .toArray();
    expect(kept.map((u) => [u.state, u.modelId])).toEqual(doc.fileIds.map(() => ['retained', id]));
    // Decided inside the switch transaction, over the files leaving the model.
    expect(snapshots.anyCalls).toEqual([{ modelId: id, fileIds: doc.fileIds, inTransaction: true }]);
  });

  it('MOD-026: no quiz and no snapshot naming the old files releases the tree as before (MOD-008)', async () => {
    const { id, doc } = await createModel();
    expect((await replace(id, await replacementTree(), 1)).state).toBe('succeeded');
    expect((await models().findOne({ _id: doc._id }))!.previousTrees ?? []).toEqual([]);
    expect(await stored(doc.fileIds)).toBe(0);
  });

  it('MOD-027: the daily cleanup releases an older tree nothing names: tree gone, its files deleted, the current tree intact', async () => {
    const { id, doc } = await createModel();
    await usedByQuiz(id);
    expect((await replace(id, await replacementTree(), 1)).state).toBe('succeeded');
    const after = (await models().findOne({ _id: doc._id }))!;
    expect(after.previousTrees).toHaveLength(1);
    await ageTrees(id);

    const run = await runCleanup();
    expect(run).toMatchObject({ releasedTrees: 1, releasedFiles: 4, keptTrees: 0 });
    const cleaned = (await models().findOne({ _id: doc._id }))!;
    expect(cleaned.previousTrees).toEqual([]);
    expect(cleaned.fileIds).toEqual(after.fileIds);
    expect(cleaned.version).toBe(after.version);
    expect(await stored(doc.fileIds)).toBe(0);
    expect(await uploads().countDocuments({ _id: { $in: doc.fileIds.map((f) => new ObjectId(f)) } })).toBe(0);
    expect(await stored(after.fileIds)).toBe(after.fileIds.length);
    expect((await download(id, after.fileIds[0]!, 'alice-sub', ['teacher'])).status).toBe(200);
    // The reference was checked again inside the releasing transaction.
    expect(snapshots.anyCalls.filter((c) => c.inTransaction)).toHaveLength(1);
    // Idempotent: nothing left to do.
    expect(await runCleanup()).toMatchObject({ releasedTrees: 0, releasedFiles: 0 });
  });

  it('MOD-027: a tree a snapshot names stays, and so does a tree retired less than a day ago (the start of an attempt)', async () => {
    const named = await seedModel();
    const namedId = named._id.toHexString();
    const file = await storedUpload(namedId, 'retained', 'named.glb');
    await pushTree(namedId, [file]);
    snapshots.files.add(`bart-sub ${namedId} ${file}`);
    const fresh = await seedModel({ name: 'Fresh' });
    const freshId = fresh._id.toHexString();
    const young = await storedUpload(freshId, 'retained', 'young.glb');
    await pushTree(freshId, [young], 60_000);

    expect(await runCleanup()).toMatchObject({ releasedTrees: 0, keptTrees: 2 });
    expect(await stored([file, young])).toBe(2);
    expect((await models().findOne({ _id: named._id }))!.previousTrees).toHaveLength(1);
    expect((await models().findOne({ _id: fresh._id }))!.previousTrees).toHaveLength(1);
    // The day is over and the last result is gone (#110 later): both go.
    snapshots.files.clear();
    await ageTrees(freshId);
    expect(await runCleanup()).toMatchObject({ releasedTrees: 2, releasedFiles: 2 });
    expect(await stored([file, young])).toBe(0);
  });

  it('MOD-027 (S6): a reference that appears after the scan is seen by the re-check in the transaction; the tree stays', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    const file = await storedUpload(id, 'retained', 'old.glb');
    await pushTree(id, [file]);
    // The scan finds nothing; an attempt starts naming the file before the releasing transaction.
    snapshots.answer = (call) => call.inTransaction;

    expect(await runCleanup()).toMatchObject({ releasedTrees: 0, keptTrees: 1 });
    expect((await models().findOne({ _id: m._id }))!.previousTrees).toHaveLength(1);
    expect(await stored([file])).toBe(1);
    expect(await uploads().findOne({ _id: new ObjectId(file) })).toMatchObject({ state: 'retained', modelId: id });
  });

  it('MOD-027 (MOD-022, MOD-023): a file the current tree or another kept tree names is never deleted', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    const current = m.fileIds[0]!;
    const [shared, onlyA, onlyB] = [
      await storedUpload(id, 'retained', 'shared.jpg'),
      await storedUpload(id, 'retained', 'a.csv'),
      await storedUpload(id, 'retained', 'b.csv'),
    ];
    // Tree A names the current model file (kept across replacements), a file tree B names too, and one of its own.
    await pushTree(id, [current, shared, onlyA], undefined, 2);
    await pushTree(id, [shared, onlyB], undefined, 3);
    snapshots.files.add(`bart-sub ${id} ${onlyB}`); // B stays

    expect(await runCleanup()).toMatchObject({ releasedTrees: 1, releasedFiles: 1, keptTrees: 1 });
    expect(await stored([onlyA])).toBe(0);
    expect(await stored([current, shared, onlyB])).toBe(3);
    expect(await uploads().findOne({ _id: new ObjectId(shared) })).toMatchObject({ state: 'retained', modelId: id });
    expect(await uploads().findOne({ _id: new ObjectId(current) })).toMatchObject({ state: 'clean', modelId: id });
    // Only A's own file was asked about: the others stay whatever a snapshot says.
    expect(snapshots.anyCalls.some((c) => c.fileIds.includes(current))).toBe(false);
    const left = (await models().findOne({ _id: m._id }))!;
    expect(left.previousTrees?.map((tr) => tr.version)).toEqual([3]);

    // B goes too once nothing names it: now the shared file is its own, the current one never.
    snapshots.files.clear();
    expect(await runCleanup()).toMatchObject({ releasedTrees: 1, releasedFiles: 2 });
    expect(await stored([shared, onlyB])).toBe(0);
    expect(await stored([current])).toBe(1);
    expect((await download(id, current, 'alice-sub', ['teacher'])).status).toBe(200);
  });

  it('MOD-027: releasedFiles counts only the uploads it released; a file reserved elsewhere is neither counted nor deleted', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    const own = await storedUpload(id, 'retained', 'own.glb');
    const foreign = await storedUpload('other-model', 'retained', 'foreign.glb');
    await pushTree(id, [own, foreign]);
    expect(await runCleanup()).toMatchObject({ releasedTrees: 1, releasedFiles: 1 });
    expect(await stored([own])).toBe(0);
    expect(await stored([foreign])).toBe(1);
    expect(await uploads().findOne({ _id: new ObjectId(foreign) })).toMatchObject({
      state: 'retained',
      modelId: 'other-model',
    });
  });

  it('MOD-027 (W7): a cleanup that lost its lease commits nothing', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    const file = await storedUpload(id, 'retained', 'old.glb');
    await pushTree(id, [file]);
    const lost = jobOf(async () => {
      throw new Error('lease lost');
    });
    await expect(runCleanup(lost)).rejects.toThrow('lease lost');
    expect((await models().findOne({ _id: m._id }))!.previousTrees).toHaveLength(1);
    expect(await uploads().findOne({ _id: new ObjectId(file) })).toMatchObject({ state: 'retained', modelId: id });
    expect(await stored([file])).toBe(1);
  });

  it('MOD-027: the job logs ids and counts only, never a model or file name', async () => {
    const m = await seedModel({ name: 'Tajný název' });
    const id = m._id.toHexString();
    await pushTree(id, [await storedUpload(id, 'retained', 'tajny-soubor.glb')]);
    const before = log.lines().length;
    await runCleanup();
    const lines = log.lines().slice(before);
    const done = lines.find((l) => l['event.action'] === 'models-previous-trees');
    expect(done).toMatchObject({
      'event.dataset': 'mish.models',
      'mish.models.released_trees': 1,
      'mish.models.released_files': 1,
      'mish.models.kept_trees': 0,
    });
    expect(JSON.stringify(lines)).not.toMatch(/Tajný|tajny-soubor/);
  });

  it('MOD-028: more than 20 older trees warns with the model id and counts, 20 do not; nothing is deleted', async () => {
    const many = await seedModel({ name: 'Many' });
    const manyId = many._id.toHexString();
    const twenty = await seedModel({ name: 'Twenty' });
    const twentyId = twenty._id.toHexString();
    for (let i = 0; i < 21; i++) {
      const f = await storedUpload(manyId, 'retained', `m${i}.glb`);
      snapshots.files.add(`bart-sub ${manyId} ${f}`);
      await pushTree(manyId, [f], undefined, i + 2);
      if (i < 20) {
        const g = await storedUpload(twentyId, 'retained', `t${i}.glb`);
        snapshots.files.add(`bart-sub ${twentyId} ${g}`);
        await pushTree(twentyId, [g], undefined, i + 2);
      }
    }
    const before = log.lines().length;
    expect(await runCleanup()).toMatchObject({ releasedTrees: 0, keptTrees: 41, warnings: 1 });
    const warnings = log
      .lines()
      .slice(before)
      .filter((l) => l['event.action'] === 'models.previous_trees');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      'log.level': 'warn',
      'event.reason': 'TREE_COUNT',
      'mish.model.id': manyId,
      'mish.models.previous_trees': 21,
    });
    expect(JSON.stringify(warnings)).not.toMatch(/Many|\.glb/);
    expect((await models().findOne({ _id: many._id }))!.previousTrees).toHaveLength(21);
  });

  it('MOD-028: the older trees of all models together over 10 % of the storage budget warn once; each alone is under it', async () => {
    const kept: string[] = [];
    for (const name of ['A', 'B']) {
      const m = await seedModel({ name });
      const id = m._id.toHexString();
      const f = await storedUpload(id, 'retained', `${name}.glb`, 400);
      snapshots.files.add(`bart-sub ${id} ${f}`);
      // A file the current tree keeps is not counted (it would be stored anyway).
      await pushTree(id, [f, m.fileIds[0]!]);
      kept.push(f);
    }
    const job = (budgetBytes: number) =>
      previousTreesCleanup({
        snapshots,
        deleteReleased: (db, ids) => app.get(ModelProcessor).deleteReleased(db, ids),
        logger: log.logger,
        budgetBytes,
      })(jobOf());
    // 10 % of the budget: 799 bytes < 400 + 400, while each model's 400 is under it.
    const before = log.lines().length;
    expect(await job(7990)).toMatchObject({ warnings: 1 });
    const warnings = log
      .lines()
      .slice(before)
      .filter((l) => l['event.action'] === 'models.previous_trees');
    expect(warnings).toEqual([
      expect.objectContaining({
        'log.level': 'warn',
        'event.reason': 'STORAGE_SHARE',
        'mish.models.previous_tree_bytes': 800,
        'mish.models.budget_bytes': 7990,
      }),
    ]);
    expect(warnings[0]).not.toHaveProperty('mish.model.id');
    // Exactly 10 % does not warn; nothing is deleted either way.
    expect(await job(8000)).toMatchObject({ warnings: 0 });
    expect(await stored(kept)).toBe(2);
  });
});

describe('PV-14: the anatomical orientation of a model (MOD-034, R94, #296)', () => {
  const put = async (id: string, body: Record<string, unknown>) =>
    http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send(body);
  const detail = async (id: string) =>
    http()
      .get(`/api/models/${id}`)
      .set(await auth('alice-sub'));

  it('createModel with front +z, up +y stores it; the detail and the listing return it in the contract shape', async () => {
    const { id, doc } = await createModel('alice-sub', 'Lebka', { orientation: { front: '+z', up: '+y' } });
    expect(doc.orientation).toEqual({ front: '+z', up: '+y' });
    const res = await detail(id);
    expect(res.status).toBe(200);
    expectShape(MODEL, res.body);
    expect(res.body.orientation).toEqual({ front: '+z', up: '+y' });
    const page = await http()
      .get('/api/models')
      .set(await auth('alice-sub'));
    expectShape(QUICK_PAGE, page.body);
    expect(page.body.elements.find((m: { id: string }) => m.id === id)?.orientation).toEqual({ front: '+z', up: '+y' });
  });

  it('without an orientation a model has none: null in the document, the detail and the listing', async () => {
    const { id, doc } = await createModel();
    expect(doc.orientation).toBeNull();
    expect((await detail(id)).body.orientation).toBeNull();
    // A document without the field (seeded) reads as null too.
    const seeded = await seedModel();
    const res = await detail(seeded._id.toHexString());
    expectShape(MODEL, res.body);
    expect(res.body.orientation).toBeNull();
  });

  it('updateModel: an orientation is saved, a body without it keeps it, null deletes it', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    expect((await put(id, { name: 'Seed', version: 1, orientation: { front: '-x', up: '+z' } })).status).toBe(202);
    expect((await models().findOne({ _id: m._id }))?.orientation).toEqual({ front: '-x', up: '+z' });
    expect((await put(id, { name: 'Seed 2', version: 2 })).status).toBe(202);
    expect(await models().findOne({ _id: m._id })).toMatchObject({
      name: 'Seed 2',
      version: 3,
      orientation: { front: '-x', up: '+z' },
    });
    expect((await put(id, { name: 'Seed 2', version: 3, orientation: null })).status).toBe(202);
    const after = await models().findOne({ _id: m._id });
    expect(after).toMatchObject({ version: 4, orientation: null });
    expect((await detail(id)).body.orientation).toBeNull();
  });

  it('DEVCR-PV-14 MINOR-2 (d13): updateModel with files stores the orientation too, at once (like the name)', async () => {
    const { id, doc } = await createModel();
    const replacement = await cleanUpload('alice-sub', 'new.glb', glb(96));
    const res = await put(id, {
      name: 'Lebka',
      version: 1,
      files: { uploadId: replacement, fileSenseType: 'MODEL' },
      orientation: { front: '+x', up: '-y' },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    // Written with the metadata, before the replacement switches (NIT-2: intended, like the name).
    expect(await models().findOne({ _id: doc._id })).toMatchObject({
      orientation: { front: '+x', up: '-y' },
      pending: { files: { uploadId: replacement } },
    });
    expect((await settle(res.body.id)).state).toBe('succeeded');
    const after = await models().findOne({ _id: doc._id });
    expect(after).toMatchObject({ orientation: { front: '+x', up: '-y' }, pending: null, files: { id: replacement } });
    expect((await detail(id)).body.orientation).toEqual({ front: '+x', up: '-y' });
  });

  it('axes that are not perpendicular are 422 ORIENTATION_NOT_PERPENDICULAR at /orientation/up; nothing changes', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    for (const orientation of [
      { front: '+z', up: '-z' },
      { front: '+x', up: '+x' },
      { front: '-y', up: '+y' },
    ]) {
      const res = await put(id, { name: 'Jiný', version: 1, orientation });
      expect(res.status, JSON.stringify(orientation)).toBe(422);
      expectShape(PROBLEM, res.body);
      expect(res.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(res.body.errors).toEqual([{ pointer: '/orientation/up', code: 'ORIENTATION_NOT_PERPENDICULAR' }]);
    }
    expect(await models().findOne({ _id: m._id })).toMatchObject({ name: 'Seed', version: 1 });
    expect((await models().findOne({ _id: m._id }))?.orientation).toBeUndefined();
    expect(await outbox().countDocuments({ type: 'ModelChanged' })).toBe(0);

    const model = await cleanUpload('alice-sub', 'organ.glb');
    const before = await models().countDocuments();
    const create = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({
        name: 'Nekolmý',
        files: { uploadId: model, fileSenseType: 'MODEL' },
        orientation: { front: '+y', up: '-y' },
      });
    expect(create.status).toBe(422);
    expect(create.body.errors).toEqual([{ pointer: '/orientation/up', code: 'ORIENTATION_NOT_PERPENDICULAR' }]);
    expect(await models().countDocuments()).toBe(before);
    // The upload stays unused (nothing was reserved).
    expect((await uploads().findOne({ _id: new ObjectId(model) }))?.modelId).toBeNull();
  });

  it('a value outside the enum, a missing axis or an extra property is 400 REQUEST_INVALID', async () => {
    const m = await seedModel();
    const id = m._id.toHexString();
    for (const orientation of [
      { front: '+w', up: '+y' },
      { front: '+Z', up: '+y' },
      { front: 'z', up: 'y' },
      { front: '+z' },
      { front: '+z', up: '+y', left: '+x' },
      '+z',
      [],
    ]) {
      const res = await put(id, { name: 'Jiný', version: 1, orientation });
      expect([JSON.stringify(orientation), res.status, res.body.code]).toEqual([
        JSON.stringify(orientation),
        400,
        'REQUEST_INVALID',
      ]);
    }
    expect(await models().findOne({ _id: m._id })).toMatchObject({ name: 'Seed', version: 1 });
  });
});

// ----------------------------------------------------------------------------------------- failed processing (#522)

describe(
  'a processing that ends without its handler cleaning up never leaves the model processing (#522)',
  { timeout: 120_000 },
  () => {
    interface Registration {
      timeoutMs: number;
      backoffBaseMs: number;
      concurrency: number;
    }
    const registration = (kind: string) =>
      (app.get(QueueWorker) as unknown as { kinds: Map<string, Registration> }).kinds.get(kind)!;
    let saved: Registration;
    /** Lets a hanging attempt go, also when the test failed before it did so itself. */
    let release: () => void = () => undefined;
    beforeEach(() => {
      const { timeoutMs, backoffBaseMs, concurrency } = registration('operation:model-processing');
      saved = { timeoutMs, backoffBaseMs, concurrency };
      registration('operation:model-processing').backoffBaseMs = 10;
    });
    afterEach(async () => {
      release();
      Object.assign(registration('operation:model-processing'), saved);
      vi.restoreAllMocks();
      // Bounded: an attempt that never ends fails its test here, not after the hook's whole limit.
      await expect
        .poll(() => (app.get(QueueWorker) as unknown as { active: Set<unknown> }).active.size, {
          timeout: ciMs(10_000),
        })
        .toBe(0);
    });

    const jobs = () => t.db.collection<{ state: string; attempts: number; kind: string }>(JOBS_COLLECTION);
    const processingJob = () => jobs().findOne({ kind: 'operation:model-processing', state: { $ne: 'succeeded' } });
    const sweep = () => app.get(JobQueue).enqueue({ kind: 'operations.failed-cleanup', payload: {} });
    /** A conversion that ends only with its attempt; on a slow machine the limit can be over before it starts. */
    const hangUntilAborted = ({ signal }: { signal: AbortSignal }) =>
      new Promise<never>((_, reject) => {
        const stop = () => reject(signal.reason as Error);
        if (signal.aborted) stop();
        else signal.addEventListener('abort', stop, { once: true });
      });
    const conversion = () => vi.spyOn(app.get(ModelConversion), 'convert');
    const converted = { viewerFileId: null, warning: null };

    const newFile = (version = 1) => cleanUpload('alice-sub', 'new.glb', glb(96 + version * 4));
    async function replace(id: string, version: number, upload?: string) {
      const file = upload ?? (await newFile(version));
      const res = await http()
        .put(`/api/models/${id}`)
        .set(await auth('alice-sub'))
        .set('Idempotency-Key', key())
        .send({ name: 'Lebka', version, files: { uploadId: file, fileSenseType: 'MODEL' } });
      return { res, file };
    }
    const modelOf = async (id: string) => (await models().findOne({ _id: new ObjectId(id) }))!;

    /** The model left `processing` with its old files and takes another replacement. */
    async function expectUsableAgain(id: string, oldFiles: readonly string[], failedUpload: string) {
      const after = await modelOf(id);
      expect(after).toMatchObject({ pending: null, processingState: 'ready', fileIds: oldFiles });
      expect((await uploads().findOne({ _id: new ObjectId(failedUpload) }))?.modelId).toBeNull();
      vi.restoreAllMocks();
      const next = await replace(id, after.version);
      expect(next.res.status, JSON.stringify(next.res.body)).toBe(202);
      expect((await settle(next.res.body.id)).state).toBe('succeeded');
    }

    it('a timeout on the last attempt: failed with the timeout as the reason, the model accepts new files', async () => {
      const { id, doc } = await createModel();
      registration('operation:model-processing').timeoutMs = 150;
      conversion().mockImplementation(hangUntilAborted);
      const { res, file } = await replace(id, doc.version);
      expect(res.status).toBe(202);
      const op = await settle(res.body.id);
      expect(op.state).toBe('failed');
      expect(op.error).toMatchObject({ code: 'OPERATION_TIMED_OUT' });
      // The next replacement is a normal one, with the normal limit.
      registration('operation:model-processing').timeoutMs = saved.timeoutMs;
      await expectUsableAgain(id, doc.fileIds, file);
    });

    it('attempts used up by lost leases: the model accepts new files and the stale attempt commits nothing', async () => {
      const { id, doc } = await createModel();
      const gate = new Promise<void>((r) => (release = r));
      conversion().mockImplementation(async () => {
        await gate;
        return converted;
      });
      // A second slot, so the take-over runs while the stale handler still holds the first one.
      registration('operation:model-processing').concurrency = 2;
      const { res, file } = await replace(id, doc.version);
      await expect.poll(() => vi.mocked(app.get(ModelConversion).convert).mock.calls.length).toBe(1);
      await jobs().updateOne(
        { kind: 'operation:model-processing', state: 'running' },
        { $set: { attempts: 3, leaseOwner: 'dead-worker', leaseUntil: new Date(Date.now() - 1) } },
      );
      const op = await settle(res.body.id);
      expect(op.state).toBe('failed');
      expect(op.error).toMatchObject({ code: 'INTERNAL_ERROR' });
      expect(await modelOf(id)).toMatchObject({ pending: null, processingState: 'ready' });
      release();
      await app.get(QueueWorker).idle();
      await expectUsableAgain(id, doc.fileIds, file);
    });

    it('a clean-up that fails the first time is run again by the periodic check', async () => {
      const { id, doc } = await createModel();
      conversion().mockRejectedValue(new Error('boom'));
      const service = app.get(ModelProcessor) as unknown as { failProcessing(...args: unknown[]): Promise<void> };
      const cleanUp = vi.spyOn(service, 'failProcessing').mockRejectedValueOnce(new Error('mongo is down'));
      const { res, file } = await replace(id, doc.version);
      await expect.poll(async () => (await processingJob())?.state, { timeout: ciMs(10_000) }).toBe('dead');
      await expect.poll(() => cleanUp.mock.calls.length).toBeGreaterThan(0);
      await app.get(QueueWorker).idle();
      await sweep();
      const op = await settle(res.body.id);
      expect(op.state).toBe('failed');
      expect(op.error).toMatchObject({ code: 'INTERNAL_ERROR' });
      await expectUsableAgain(id, doc.fileIds, file);
    });

    it('attempts whose final write never gets through switch nothing', async () => {
      const { id, doc } = await createModel();
      // Uploaded first: its file-check has a final write too.
      const upload = await newFile();
      failFinalWrite(app.get(OperationsService), Infinity);
      const { res, file } = await replace(id, doc.version, upload);
      const op = await settle(res.body.id);
      expect(op.error).toMatchObject({ code: 'INTERNAL_ERROR' });
      await expectUsableAgain(id, doc.fileIds, file);
    });

    it('the final write of a replacement fails once: succeeded, the model switched once (#566)', async () => {
      const { id, doc } = await createModel();
      const events = await outbox().countDocuments({ type: 'ModelChanged' });
      const upload = await newFile();
      failFinalWrite(app.get(OperationsService));
      const { res, file } = await replace(id, doc.version, upload);
      const op = await settle(res.body.id);
      expect(op.error).toBeNull();
      expect(op.state).toBe('succeeded');
      expect(op.result).toMatchObject({ warnings: expect.any(Array) });
      expect((await jobs().findOne({ kind: 'operation:model-processing', attempts: 2 }))?.state).toBe('succeeded');
      expect(await modelOf(id)).toMatchObject({ pending: null, processingState: 'ready', fileIds: [file] });
      expect(await outbox().countDocuments({ type: 'ModelChanged' })).toBe(events + 1);
    });

    it.each(['create', 'replace'] as const)(
      'a refused CSV keeps its reason when the final write of a %s fails once (#566)',
      async (mode) => {
        const doc = mode === 'replace' ? (await createModel()).doc : undefined;
        const [m, tex, csv] = [
          await cleanUpload('alice-sub', 'organ.glb'),
          await cleanUpload('alice-sub', 'detail.jpg'),
          await cleanUpload('alice-sub', 'detail.csv', Buffer.from('#ff0000;Head\ninvalid-row\n')),
        ];
        const files = {
          uploadId: m,
          fileSenseType: 'MODEL',
          relatedFiles: [
            {
              uploadId: tex,
              fileSenseType: 'OTHER_TEXTURE',
              relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }],
            },
          ],
        };
        failFinalWrite(app.get(OperationsService));
        const request =
          doc === undefined ? http().post('/api/models') : http().put(`/api/models/${doc._id.toHexString()}`);
        const res = await request
          .set(await auth('alice-sub'))
          .set('Idempotency-Key', key())
          .send({ name: 'Lebka', files, ...(doc === undefined ? {} : { version: doc.version }) });
        expect(res.status, JSON.stringify(res.body)).toBe(202);
        const op = await settle(res.body.id);
        expect(op.error).toMatchObject({ code: 'CSV_INVALID' });
        expect((await jobs().findOne({ kind: 'operation:model-processing', attempts: 2 }))?.state).toBe('succeeded');
        if (doc === undefined) expect(await models().countDocuments()).toBe(0);
        else
          expect(await modelOf(doc._id.toHexString())).toMatchObject({
            pending: null,
            processingState: 'ready',
            fileIds: doc.fileIds,
          });
        expect((await uploads().findOne({ _id: new ObjectId(csv) }))?.modelId).toBeNull();
      },
    );

    /** The kind's clean-up, called as the operations module calls it. */
    const onFailed = (operationId: string, modelId: string, mode: 'create' | 'replace') => {
      const service = app.get(OperationsService) as unknown as {
        kinds: Map<string, { onFailed(failure: unknown): Promise<void> }>;
      };
      const client = appClient();
      return service.kinds
        .get('model-processing')!
        .onFailed({ operationId, payload: { modelId, mode }, client, db: client.db() });
    };

    it('a late clean-up of an older operation leaves a newer replacement alone', async () => {
      const { id, doc } = await createModel();
      const gate = new Promise<void>((r) => (release = r));
      conversion().mockImplementation(async () => {
        await gate;
        return converted;
      });
      const { res, file } = await replace(id, doc.version);
      const before = await modelOf(id);

      await Promise.all([onFailed('older-operation', id, 'replace'), onFailed('older-operation', id, 'create')]);

      expect(await modelOf(id)).toEqual(before);
      expect((await uploads().findOne({ _id: new ObjectId(file) }))?.modelId).toBe(id);
      release();
      expect((await settle(res.body.id)).state).toBe('succeeded');
      expect(await modelOf(id)).toMatchObject({ processingState: 'ready', fileIds: [file] });
    });

    it.each(['create', 'replace'] as const)(
      'the clean-up of a %s run twice at once, and again, changes the model once',
      async (mode) => {
        const uploaded = await cleanUpload('alice-sub', 'organ.glb');
        const doc = await seedModel({
          processingState: 'processing',
          ...(mode === 'create' ? { files: null, fileIds: [] } : {}),
          pending: { files: { uploadId: uploaded, fileSenseType: 'MODEL' }, operationId: 'op-twice' },
        });
        const id = doc._id.toHexString();
        await uploads().updateOne({ _id: new ObjectId(uploaded) }, { $set: { modelId: id } });

        await Promise.all([onFailed('op-twice', id, mode), onFailed('op-twice', id, mode)]);
        const once = await models().findOne({ _id: doc._id });
        await onFailed('op-twice', id, mode);

        expect(await models().findOne({ _id: doc._id })).toEqual(once);
        if (mode === 'create') expect(once).toBeNull();
        else expect(once).toMatchObject({ pending: null, processingState: 'ready', version: doc.version });
        expect(await outbox().countDocuments({ type: 'ModelDeleted' })).toBe(mode === 'create' ? 1 : 0);
        expect((await uploads().findOne({ _id: new ObjectId(uploaded) }))?.modelId).toBeNull();
      },
    );

    it('a job that is gone: the periodic check releases the model, the attempt still running commits nothing', async () => {
      const { id, doc } = await createModel();
      const gate = new Promise<void>((r) => (release = r));
      conversion().mockImplementation(async () => {
        await gate;
        return converted;
      });
      const { res, file } = await replace(id, doc.version);
      await expect.poll(() => vi.mocked(app.get(ModelConversion).convert).mock.calls.length).toBe(1);
      await jobs().deleteOne({ kind: 'operation:model-processing', state: 'running' });
      await sweep();
      expect((await settle(res.body.id)).state).toBe('failed');
      release();
      await app.get(QueueWorker).idle();
      await expectUsableAgain(id, doc.fileIds, file);
    });

    describe('the model says why its last replacement failed (#586)', () => {
      /** getModel as `sub`; the reason is read from the response the contract describes. */
      const read = async (id: string, sub = 'alice-sub', roles = ['teacher']) => {
        const res = await http()
          .get(`/api/models/${id}`)
          .set(await auth(sub, roles));
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        expectShape(MODEL, res.body);
        return res.body as { version: number; replacementError: Record<string, unknown> | null };
      };
      /** A replacement by `sub` that model-processing refuses because of its areas CSV. */
      async function badReplacement(id: string, sub = 'alice-sub', roles = ['teacher']) {
        const file = async (name: string, content: Buffer) => {
          const res = await upload(sub, name, content, key(), roles);
          return ((await settle(res.body.id)).result as { uploadId: string }).uploadId;
        };
        const files = {
          uploadId: await file('new.glb', glb(96)),
          fileSenseType: 'MODEL',
          relatedFiles: [
            {
              uploadId: await file('new.jpg', jpeg(5)),
              fileSenseType: 'OTHER_TEXTURE',
              relatedFiles: [
                { uploadId: await file('oblasti.csv', Buffer.from('#ff0000;Head\nbad\n')), fileSenseType: 'CSV_FILE' },
              ],
            },
          ],
        };
        const res = await http()
          .put(`/api/models/${id}`)
          .set(await auth(sub, roles))
          .set('Idempotency-Key', key())
          .send({ name: 'Lebka', version: (await modelOf(id)).version, files });
        expect(res.status, JSON.stringify(res.body)).toBe(202);
        const op = await settle(res.body.id);
        expect(op.error).toMatchObject({ code: 'CSV_INVALID' });
        return op;
      }
      const csvError = { code: 'CSV_INVALID', status: 422, params: { fileName: 'oblasti.csv', lines: [2] } };

      it('tells the owner and the administrator; a student and another teacher get null', async () => {
        const { id } = await createModel();
        expect((await read(id)).replacementError).toBeNull();
        await badReplacement(id);
        await models().updateOne({ _id: new ObjectId(id) }, { $set: { state: 'published' } });

        expect((await read(id)).replacementError).toMatchObject(csvError);
        expect((await read(id, 'carol-sub', ['admin'])).replacementError).toMatchObject(csvError);
        expect((await read(id, 'bart-sub', ['student'])).replacementError).toBeNull();
        expect((await read(id, 'dana-sub')).replacementError).toBeNull();
        const batch = await http()
          .get(`/api/models/batch?ids=${id}`)
          .set(await auth('bart-sub', ['student']));
        expect(batch.body[0].replacementError).toBeNull();
        // The list and the summary do not carry it at all.
        for (const url of ['/api/models', `/api/models/${id}/summary`]) {
          const res = await http()
            .get(url)
            .set(await auth('alice-sub'));
          expect(JSON.stringify(res.body)).not.toContain('replacementError');
          expect(JSON.stringify(res.body)).not.toContain('oblasti.csv');
        }
      });

      it('an owner without the teacher role may not replace the files and gets null', async () => {
        const { id } = await createModel();
        await badReplacement(id);
        expect((await read(id, 'alice-sub', ['admin'])).replacementError).toBeNull();
      });

      it('after an administrator replaced the files the owner learns the reason without the details', async () => {
        const { id } = await createModel();
        await badReplacement(id, 'carol-sub', ['admin']);
        const owner = (await read(id)).replacementError;
        expect(owner).toMatchObject({ code: 'CSV_INVALID' });
        expect(owner).not.toHaveProperty('params');
        expect((await read(id, 'carol-sub', ['admin'])).replacementError).toMatchObject(csvError);
      });

      it('a new owner learns the reason without the details, the former owner gets null', async () => {
        const { id } = await createModel();
        await badReplacement(id);
        await models().updateOne({ _id: new ObjectId(id) }, { $set: { ownerId: 'dana-sub', state: 'published' } });
        const next = (await read(id, 'dana-sub')).replacementError;
        expect(next).toMatchObject({ code: 'CSV_INVALID' });
        expect(next).not.toHaveProperty('params');
        expect((await read(id)).replacementError).toBeNull();
      });

      it('stays through an edit without files and a running replacement; a success clears it', async () => {
        const { id } = await createModel();
        await badReplacement(id);
        const edit = await http()
          .put(`/api/models/${id}`)
          .set(await auth('alice-sub'))
          .set('Idempotency-Key', key())
          .send({ name: 'Jiná lebka', version: (await modelOf(id)).version });
        expect(edit.status).toBe(202);
        expect((await read(id)).replacementError).toMatchObject(csvError);

        const gate = new Promise<void>((r) => (release = r));
        conversion().mockImplementation(async () => {
          await gate;
          return converted;
        });
        const { res } = await replace(id, (await modelOf(id)).version);
        await expect.poll(() => vi.mocked(app.get(ModelConversion).convert).mock.calls.length).toBe(1);
        expect((await read(id)).replacementError).toMatchObject(csvError);
        release();
        expect((await settle(res.body.id)).state).toBe('succeeded');
        expect((await read(id)).replacementError).toBeNull();
      });

      it('a timeout, then a lost job: the last failure is told', async () => {
        const { id, doc } = await createModel();
        registration('operation:model-processing').timeoutMs = 150;
        conversion().mockImplementation(hangUntilAborted);
        const timedOut = await replace(id, doc.version);
        await settle(timedOut.res.body.id);
        expect((await read(id)).replacementError).toMatchObject({ code: 'OPERATION_TIMED_OUT' });
        registration('operation:model-processing').timeoutMs = saved.timeoutMs;
        await app.get(QueueWorker).idle();

        const gate = new Promise<void>((r) => (release = r));
        vi.restoreAllMocks();
        conversion().mockImplementation(async () => {
          await gate;
          return converted;
        });
        const lost = await replace(id, (await modelOf(id)).version);
        await expect.poll(() => vi.mocked(app.get(ModelConversion).convert).mock.calls.length).toBe(1);
        await jobs().deleteOne({ kind: 'operation:model-processing', state: 'running' });
        await sweep();
        expect((await settle(lost.res.body.id)).state).toBe('failed');
        expect((await read(id)).replacementError).toMatchObject({ code: 'INTERNAL_ERROR' });
      });

      it('a late clean-up of an older operation writes nothing over a newer success', async () => {
        const { id } = await createModel();
        await badReplacement(id);
        const older = (await ops().findOne({ state: 'failed' }))!._id;
        const { res } = await replace(id, (await modelOf(id)).version);
        expect((await settle(res.body.id)).state).toBe('succeeded');
        await onFailed(older, id, 'replace');
        expect((await read(id)).replacementError).toBeNull();
      });

      it('a failed draft has no old files in use: nothing is told', async () => {
        const doc = await seedModel({ processingState: 'processing', files: null, fileIds: [] });
        const id = doc._id.toHexString();
        await badReplacement(id);
        expect((await read(id)).replacementError).toBeNull();
      });
    });

    describe('file-check', () => {
      let fileCheck: Registration;
      beforeEach(() => {
        const { timeoutMs, backoffBaseMs, concurrency } = registration('operation:file-check');
        fileCheck = { timeoutMs, backoffBaseMs, concurrency };
        registration('operation:file-check').backoffBaseMs = 1;
      });
      afterEach(() => {
        Object.assign(registration('operation:file-check'), fileCheck);
      });

      const jobOfUpload = (id: string) =>
        t.db.collection<{ _id: string; attempts: number; state: string }>(JOBS_COLLECTION).findOne({ _id: id });

      it.each([
        ['a clean file', 'organ.glb', 'succeeded'],
        ['a refused file', 'bad.glb', 'failed'],
      ])('the final write fails once, %s: the same end on the second run (#566)', async (_, fileName, state) => {
        failFinalWrite(app.get(OperationsService));
        const content = state === 'succeeded' ? FILES['organ.glb'] : Buffer.from('no model at all');
        const res = await upload('alice-sub', fileName, content);
        const op = await settle(res.body.id);
        expect(op.state).toBe(state);
        if (state === 'failed') expect(op.error).toMatchObject({ code: 'FILE_TYPE_MISMATCH' });
        expect((await jobOfUpload(res.body.id))?.attempts).toBe(2);
        expect((await uploads().findOne({ _id: new ObjectId(res.body.resource.id) }))?.state).toBe(
          state === 'succeeded' ? 'clean' : 'failed',
        );
        expect(await gridFiles().countDocuments()).toBe(state === 'succeeded' ? 1 : 0);
      });

      it('a refused file not deleted yet: the repeated job only deletes it (#566)', async () => {
        const service = app.get(UploadsService) as unknown as { deleteRefused(...args: unknown[]): Promise<void> };
        vi.spyOn(service, 'deleteRefused').mockRejectedValueOnce(new Error('the process ends here'));
        const scan = vi.spyOn(scanner, 'scan');
        const res = await upload('alice-sub', 'bad.glb', Buffer.from('no model at all'));
        const before = await settle(res.body.id);
        expect(before.error).toMatchObject({ code: 'FILE_TYPE_MISMATCH' });
        await expect.poll(() => gridFiles().countDocuments()).toBe(0);
        await app.get(QueueWorker).idle();
        expect((await jobOfUpload(res.body.id))?.attempts).toBe(2);
        expect(scan).toHaveBeenCalledTimes(1);
        expect(await ops().findOne({ _id: res.body.id })).toEqual(before);
      });

      it('the process ends on the last attempt before the refused file is deleted: the dead job deletes it (#566)', async () => {
        const service = app.get(UploadsService) as unknown as { deleteRefused(...args: unknown[]): Promise<void> };
        const gate = new Promise<void>((r) => (release = r));
        // The first attempt never gets to delete; its lease then runs out, as after a kill.
        const remove = vi.spyOn(service, 'deleteRefused').mockImplementationOnce(() => gate);
        registration('operation:file-check').concurrency = 2;
        const res = await upload('alice-sub', 'bad.glb', Buffer.from('no model at all'));
        await expect.poll(() => remove.mock.calls.length).toBe(1);
        const before = (await ops().findOne({ _id: res.body.id }))!;
        expect(before.state).toBe('failed');
        expect(await gridFiles().countDocuments()).toBe(1);
        await jobs().updateOne(
          { kind: 'operation:file-check', state: 'running' },
          { $set: { attempts: 10, leaseOwner: 'dead-worker', leaseUntil: new Date(Date.now() - 1) } },
        );
        await expect.poll(() => gridFiles().countDocuments()).toBe(0);
        expect((await jobOfUpload(res.body.id))?.state).toBe('dead');
        expect(await ops().findOne({ _id: res.body.id })).toEqual(before);
        release();
      });

      it('a stale attempt that refuses a file the newer one passed changes and deletes nothing (#566)', async () => {
        let first = true;
        const gate = new Promise<void>((r) => (release = r));
        const scan = vi.spyOn(scanner, 'scan').mockImplementation(async (content) => {
          if (!Buffer.isBuffer(content)) for await (const _ of content);
          if (!first) return { verdict: 'clean' };
          first = false;
          await gate;
          return { verdict: 'infected', signature: 'Eicar-Test-Signature' };
        });
        registration('operation:file-check').concurrency = 2;
        const res = await upload('alice-sub', 'organ.glb', FILES['organ.glb']);
        await expect.poll(() => scan.mock.calls.length).toBe(1);
        await jobs().updateOne(
          { kind: 'operation:file-check', state: 'running' },
          { $set: { leaseOwner: 'dead-worker', leaseUntil: new Date(Date.now() - 1) } },
        );
        await expect.poll(async () => (await ops().findOne({ _id: res.body.id }))?.state).toBe('succeeded');
        release();
        await app.get(QueueWorker).idle();
        expect((await ops().findOne({ _id: res.body.id }))?.state).toBe('succeeded');
        expect((await uploads().findOne({ _id: new ObjectId(res.body.resource.id) }))?.state).toBe('clean');
        expect(await gridFiles().countDocuments()).toBe(1);
      });

      it('attempts that all time out give the file up, with the timeout as the reason', async () => {
        registration('operation:file-check').timeoutMs = 100;
        vi.spyOn(scanner, 'scan').mockImplementation(
          () => new Promise((_, reject) => setTimeout(() => reject(new Error('clamd too slow')), 300)),
        );
        const res = await upload('alice-sub', 'organ.glb', FILES['organ.glb']);
        const op = await settle(res.body.id, ciMs(60_000));
        expect(op.error).toMatchObject({ code: 'OPERATION_TIMED_OUT' });
        expect((await uploads().findOne({ _id: new ObjectId(op.resource!.id) }))?.state).toBe('failed');
        expect(await gridFiles().countDocuments()).toBe(0);
      });

      it('attempts used up by lost leases give the file up; a checked file is never deleted', async () => {
        const checked = await cleanUpload('alice-sub', 'organ.glb');
        scanner.mode = 'unavailable';
        registration('operation:file-check').backoffBaseMs = 600_000;
        const res = await upload('alice-sub', 'main.jpg', FILES['main.jpg']);
        const queued = { kind: 'operation:file-check', state: 'queued', attempts: 1 };
        await expect.poll(async () => await jobs().countDocuments(queued)).toBe(1);
        // Its own ten attempts are used up here, besides the one that waited for the antivirus.
        await jobs().updateOne(queued, {
          $set: { state: 'running', attempts: 11, leaseOwner: 'dead-worker', leaseUntil: new Date(Date.now() - 1) },
        });
        const op = await settle(res.body.id);
        expect(op.error).toMatchObject({ code: 'INTERNAL_ERROR' });
        expect((await uploads().findOne({ _id: new ObjectId(op.resource!.id) }))?.state).toBe('failed');
        expect(await gridFiles().countDocuments()).toBe(1);

        const service = app.get(OperationsService) as unknown as {
          kinds: Map<string, { onFailed(failure: unknown): Promise<void> }>;
        };
        await service.kinds.get('file-check')!.onFailed({ payload: { uploadId: checked }, db: t.db });
        expect((await uploads().findOne({ _id: new ObjectId(checked) }))?.state).toBe('clean');
        expect(await gridFiles().countDocuments({ _id: new ObjectId(checked) })).toBe(1);
      });
    });
  },
);

describe('deleteModel is refused over another version than the one the guard decided on (R105)', () => {
  it('the owner changes after the load → the previous owner’s delete over the new version is 409, the model stays', async () => {
    const doc = await seedModel({ ownerId: 'alice-sub' });
    const id = doc._id.toHexString();
    const admin = await auth('carol-sub', ['admin']);
    afterNextRead(app.get(ModelsService), async () => {
      const moved = await http()
        .put(`/api/models/${id}/owner`)
        .set(admin)
        .send({ ownerId: 'dana-sub', version: doc.version });
      expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    });
    const res = await http()
      .delete(`/api/models/${id}?version=${doc.version + 1}`)
      .set(await auth('alice-sub'));
    expect([res.status, res.body.code, res.body.params]).toEqual([
      409,
      'VERSION_CONFLICT',
      { currentVersion: doc.version + 1 },
    ]);
    expect(await models().findOne({ _id: doc._id })).toMatchObject({ ownerId: 'dana-sub' });
    expect(await outbox().countDocuments({ type: 'ModelDeleted' })).toBe(0);
  });
});

describe('writes of a model are refused over another version than the one the guard decided on (R105)', () => {
  it.each([
    ['update', 'draft'],
    ['publish', 'draft'],
    ['unpublish', 'published'],
  ] as const)(
    'the owner changes after the load → the previous owner’s %s over the new version is 409, nothing written',
    async (operation, state) => {
      const doc = await seedModel({ ownerId: 'alice-sub', state });
      const id = doc._id.toHexString();
      const owner = await auth('alice-sub');
      const admin = await auth('carol-sub', ['admin']);
      afterNextRead(app.get(ModelsService), async () => {
        const moved = await http()
          .put(`/api/models/${id}/owner`)
          .set(admin)
          .send({ ownerId: 'dana-sub', version: doc.version });
        expect(moved.status, JSON.stringify(moved.body)).toBe(200);
      });
      const version = doc.version + 1;
      const res =
        operation === 'update'
          ? await http()
              .put(`/api/models/${id}`)
              .set(owner)
              .set('Idempotency-Key', key())
              .send({ name: 'Přejmenovaný', version })
          : await http().post(`/api/models/${id}/${operation}`).set(owner).send({ version });
      expect([res.status, res.body.code, res.body.params], JSON.stringify(res.body)).toEqual([
        409,
        'VERSION_CONFLICT',
        { currentVersion: version },
      ]);
      expect(await models().findOne({ _id: doc._id })).toMatchObject({
        name: doc.name,
        state,
        ownerId: 'dana-sub',
        version,
      });
      // Only the owner change left an event behind.
      expect(await outbox().countDocuments({ type: 'ModelChanged' })).toBe(1);
      expect(await outbox().countDocuments({ type: 'ModelPublished' })).toBe(0);
      expect(await outbox().countDocuments({ type: 'ModelUnpublished' })).toBe(0);
    },
  );
});

describe('writes of a model deleted after the guard’s load', () => {
  it.each([
    ['update', 'draft'],
    ['publish', 'draft'],
    ['unpublish', 'published'],
  ] as const)(
    '%s over a newer version of the deleted model is 404, not a version conflict',
    async (operation, state) => {
      const doc = await seedModel({ ownerId: 'alice-sub', state });
      const id = doc._id.toHexString();
      const owner = await auth('alice-sub');
      afterNextRead(app.get(ModelsService), async () => {
        const deleted = await http().delete(`/api/models/${id}?version=${doc.version}`).set(owner);
        expect(deleted.status, JSON.stringify(deleted.body)).toBe(204);
      });
      const version = doc.version + 1;
      const res =
        operation === 'update'
          ? await http()
              .put(`/api/models/${id}`)
              .set(owner)
              .set('Idempotency-Key', key())
              .send({ name: 'Přejmenovaný', version })
          : await http().post(`/api/models/${id}/${operation}`).set(owner).send({ version });
      expect([res.status, res.body.code], JSON.stringify(res.body)).toEqual([404, 'NOT_FOUND']);
    },
  );
});

describe('an upload whose commit is not answered keeps its file (#737)', () => {
  it('the record points to a stored file, and the repeat returns the same upload', async () => {
    const commit = loseCommitAnswer(
      app.get<MongoClient>(KIT_MONGO),
      async () => (await uploads().countDocuments()) > 0,
    );
    try {
      const lost = await upload('alice-sub', 'organ.glb', FILES['organ.glb'], 'lost-commit-upload');
      expect(commit.lost()).toBe(true);
      expect(lost.status).toBe(503);
      expect(await gridFiles().countDocuments({ _id: (await uploads().findOne())!._id })).toBe(1);
      const again = await upload('alice-sub', 'organ.glb', FILES['organ.glb'], 'lost-commit-upload');
      expect(again.status).toBe(202);
      expect((await settle(again.body.id)).state).toBe('succeeded');
      expect(await gridFiles().countDocuments()).toBe(1);
    } finally {
      commit.restore();
    }
  });
});

describe('the origin of the work of a model (MOD-052)', () => {
  const put = async (id: string, body: Record<string, unknown>) =>
    http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send(body);
  const detail = async (id: string) =>
    http()
      .get(`/api/models/${id}`)
      .set(await auth('alice-sub'));
  const origin = { author: 'Jan Novák', source: 'https://example.org/skull', license: 'CC BY 4.0' };

  it('createModel stores it trimmed; the detail and the listing return it in the contract shape', async () => {
    const { id, doc } = await createModel('alice-sub', 'Lebka', {
      origin: { author: ' Jan Novák ', source: origin.source, license: origin.license },
    });
    expect(doc.origin).toEqual(origin);
    const res = await detail(id);
    expectShape(MODEL, res.body);
    expect(res.body.origin).toEqual(origin);
    const page = await http()
      .get('/api/models')
      .set(await auth('alice-sub'));
    expectShape(QUICK_PAGE, page.body);
    expect(page.body.elements.find((m: { id: string }) => m.id === id)?.origin).toEqual(origin);
  });

  it('without one it is null; an update without the field keeps it, null and all-empty delete it', async () => {
    const { id } = await createModel();
    expect((await detail(id)).body.origin).toBeNull();
    let version = (await detail(id)).body.version as number;
    const save = async (body: Record<string, unknown>) => {
      const res = await put(id, { name: 'Lebka', version, ...body });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      const read = (await detail(id)).body;
      version = read.version as number;
      return read.origin as unknown;
    };
    expect(await save({ origin: { author: 'Jan Novák' } })).toEqual({
      author: 'Jan Novák',
      source: null,
      license: null,
    });
    expect(await save({})).toMatchObject({ author: 'Jan Novák' });
    expect(await save({ origin: { author: '  ', source: '', license: null } })).toBeNull();
    expect(await save({ origin })).toEqual(origin);
    expect(await save({ origin: null })).toBeNull();
  });

  it('a too long or unknown field is refused', async () => {
    const { id } = await createModel();
    const version = (await detail(id)).body.version as number;
    for (const bad of [{ author: 'a'.repeat(201) }, { source: 'a'.repeat(2049) }, { url: 'x' }])
      expect((await put(id, { name: 'Lebka', version, origin: bad })).status).toBe(400);
  });
});
