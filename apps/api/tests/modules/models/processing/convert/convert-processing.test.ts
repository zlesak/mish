import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { Readable } from 'node:stream';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import jpeg from 'jpeg-js';
import { ObjectId, type GridFSFile } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import { defaultFlagValues, type FlagName } from '@mish/flags';
import type { ServerFlags } from '@mish/flags/server';
import {
  JOBS_COLLECTION,
  loadMatrix,
  OUTBOX_COLLECTION,
  ServiceKitModule,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp } from '../../../../../src/configure-app';
import { HealthController } from '../../../../../src/health/health.controller';
import { runMigrations } from '../../../../../src/migrations/run-migrations';
import { RELEASE_COMMIT } from '../../../../../src/version/release-commit';
import { FEATURE_FLAGS, FlagsModule } from '../../../../../src/modules/flags';
import { OperationsModule } from '../../../../../src/modules/operations';
import { storeStream } from '../../../../../src/modules/models/file-store';
import {
  FILES_BUCKET,
  MODELS_COLLECTION,
  UPLOADS_COLLECTION,
  type ModelDocument,
  type UploadDocument,
} from '../../../../../src/modules/models/model';
import { MODELS_OPTIONS, modelsOptionsSchema, VIRUS_SCANNER } from '../../../../../src/modules/models/options';
import { AttemptSnapshotFiles, ModelsModule } from '../../../../../src/modules/models/index';
import { ModelConversion } from '../../../../../src/modules/models/processing/convert/conversion';

// The CONVERT step inside model-processing, end to end on a Testcontainers Mongo replica set (M2-12, ADR 0005
// R28/R29): an uploaded OBJ becomes a converted GLB (`viewerFileId`) next to the original; the GLB follows every rule of
// the model's other files (FILE-019, D7 drafts, replacement and delete in the same fenced switch, AS-06 cleanup); the
// flag `models.conversion` switches it off; over a limit the model keeps its original with a warning; and the app's
// event loop keeps answering /api/health/live during a 150 MB conversion. The converter alone: convert.test.ts.

vi.setConfig({ testTimeout: 60_000 });

const repoRoot = path.resolve(__dirname, '../../../../../../..');
const OPERATIONS = 'operations';
interface OperationDocument {
  _id: string;
  state: string;
  resource: { id: string } | null;
  result?: unknown;
  error: unknown;
  progress: { step?: string } | null;
}

class CleanScanner implements VirusScanner {
  async scan(content: Readable | Buffer): Promise<ScanVerdict> {
    if (!Buffer.isBuffer(content)) for await (const _ of content);
    return { verdict: 'clean' };
  }
}

/** FEATURE_FLAGS with values a test can change (the real provider reads FEATURE_FLAGS once at start). */
const flagValues: Record<FlagName, boolean> = { ...defaultFlagValues() };
const flags: Pick<ServerFlags, 'isEnabled' | 'webValues'> = {
  isEnabled: async (name) => flagValues[name],
  webValues: () => ({
    rum: flagValues.rum,
    'chapters.moodle-import': flagValues['chapters.moodle-import'],
    'analytics.client': flagValues['analytics.client'],
    'analytics.reading-time': flagValues['analytics.reading-time'],
  }),
};

const MAX_BYTES = 8 * 1024 * 1024;
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
let conversion: ModelConversion;
const log = captureLogger();

/**
 * The `assessment` port (MOD-026) answering "no attempt or result names it": without any port a replacement keeps the
 * old tree (fail closed), and this file tests that a replacement of a model nobody uses releases the old GLB.
 */
@Global()
@Module({
  providers: [
    {
      provide: AttemptSnapshotFiles,
      useValue: {
        hasSnapshotFile: async () => false,
        anySnapshotFile: async () => false,
      } satisfies AttemptSnapshotFiles,
    },
  ],
  exports: [AttemptSnapshotFiles],
})
class NoSnapshotsModule {}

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
          CLEANUP_INTERVAL_S: '86400',
        }),
        matrix: loadMatrix(),
        logger: log.logger,
        keys: issuer.keys,
      }),
      FlagsModule.forRoot(defaultFlagValues()),
      OperationsModule,
      NoSnapshotsModule,
      ModelsModule,
    ],
    // The real liveness probe of the app (src/app.module.ts).
    controllers: [HealthController],
    providers: [{ provide: RELEASE_COMMIT, useValue: '0'.repeat(40) }],
  })
    .overrideProvider(MODELS_OPTIONS)
    .useValue(modelsOptionsSchema.parse({ MODEL_UPLOAD_MAX_BYTES: String(MAX_BYTES) }))
    .overrideProvider(VIRUS_SCANNER)
    .useValue(new CleanScanner())
    .overrideProvider(FEATURE_FLAGS)
    .useValue(flags)
    .compile();
  app = configureApp(ref.createNestApplication({ logger: false }));
  await app.listen(0, '127.0.0.1');
  conversion = app.get(ModelConversion);
});
afterAll(async () => {
  await app.close();
  await t.close();
});
const DEFAULT_LIMITS = { timeoutMs: 120_000, maxHeapMb: 256, maxMemoryMb: 512, glbRecodeMaxMb: 32 };
beforeEach(async () => {
  Object.assign(flagValues, defaultFlagValues());
  conversion.runner.limits = { ...DEFAULT_LIMITS };
  for (const c of [
    MODELS_COLLECTION,
    UPLOADS_COLLECTION,
    OPERATIONS,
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
const key = () => `convert-key-${++keyN}-abcdef`;
const models = () => t.db.collection<ModelDocument>(MODELS_COLLECTION);
const uploads = () => t.db.collection<UploadDocument>(UPLOADS_COLLECTION);
const ops = () => t.db.collection<OperationDocument>(OPERATIONS);
const gridFiles = () => t.db.collection<GridFSFile>(`${FILES_BUCKET}.files`);
const modelDoc = async (id: string) => (await models().findOne({ _id: new ObjectId(id) }))!;

// --------------------------------------------------------------------------------------------------- contract

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'model.yaml'])
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
const expectShape = (ref: string, body: unknown) => {
  const validate = ajv.getSchema(`https://mish.test/api/${ref}`)!;
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
};

// --------------------------------------------------------------------------------------------------- fixtures

/** An `n` × `n` grid OBJ with texture coordinates (the converter's input). */
function gridObj(n: number): Buffer {
  const lines: string[] = ['mtllib grid.mtl'];
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) lines.push(`v ${x / n} ${y / n} 0`);
  for (let y = 0; y <= n; y++) for (let x = 0; x <= n; x++) lines.push(`vt ${x / n} ${y / n}`);
  const id = (x: number, y: number) => y * (n + 1) + x + 1;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const [a, b, c, d] = [id(x, y), id(x + 1, y), id(x + 1, y + 1), id(x, y + 1)];
      lines.push(`f ${a}/${a} ${b}/${b} ${c}/${c} ${d}/${d}`);
    }
  return Buffer.from(`${lines.join('\n')}\n`);
}
const texture = (r: number) => {
  const data = Buffer.alloc(16 * 16 * 4, 255);
  for (let i = 0; i < data.length; i += 4) data[i] = r;
  return Buffer.from(jpeg.encode({ width: 16, height: 16, data }, 90).data);
};

async function settle(operationId: string, timeout = ciMs(30_000)): Promise<OperationDocument> {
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

async function cleanUpload(sub: string, fileName: string, content: Buffer): Promise<string> {
  const res = await http()
    .post('/api/models/uploads')
    .set(await auth(sub))
    .set('Idempotency-Key', key())
    .attach('file', content, fileName);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const op = await settle(res.body.id);
  expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
  return (op.result as { uploadId: string }).uploadId;
}

/** femur-like: OBJ → [main.jpg (MAIN), detail.jpg (OTHER) → detail.csv]; returns the model and its operation. */
async function treeOf(sub: string, modelUploadId: string) {
  const main = await cleanUpload(sub, 'main.jpg', texture(10));
  const detail = await cleanUpload(sub, 'detail.jpg', texture(200));
  const csv = await cleanUpload(sub, 'detail.csv', Buffer.from('#c8ffff;Hlavice\n'));
  return {
    uploadId: modelUploadId,
    fileSenseType: 'MODEL',
    relatedFiles: [
      { uploadId: main, fileSenseType: 'MAIN_TEXTURE' },
      {
        uploadId: detail,
        fileSenseType: 'OTHER_TEXTURE',
        relatedFiles: [{ uploadId: csv, fileSenseType: 'CSV_FILE' }],
      },
    ],
  };
}

async function createModel(sub = 'alice-sub', obj = gridObj(20), fileName = 'femur.obj') {
  const files = await treeOf(sub, await cleanUpload(sub, fileName, obj));
  const res = await http()
    .post('/api/models')
    .set(await auth(sub))
    .set('Idempotency-Key', key())
    .send({ name: 'Femur', files });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  const op = await settle(res.body.id);
  expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
  const id = op.resource!.id;
  return { id, op, doc: await modelDoc(id) };
}

const download = async (modelId: string, fileId: string, sub = 'alice-sub', roles = ['teacher']) =>
  http()
    .get(`/api/models/${modelId}/files/${fileId}`)
    .set(await auth(sub, roles))
    .buffer(true)
    .parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => done(null, Buffer.concat(parts)));
    });

/** The converted file belongs to the model exactly like its tree (the invariant FILE-019 relies on). */
function expectOwnedViewerFile(doc: ModelDocument) {
  expect(doc.viewerFileId).toEqual(expect.any(String));
  expect(doc.fileIds).toContain(doc.viewerFileId);
  expect(doc.viewerFileId).not.toBe(doc.files!.id);
}

// ----------------------------------------------------------------------------------------------------- tests

describe('CONVERT step of model-processing (R28/R29)', () => {
  it('an OBJ model gets a converted GLB (viewerFileId) next to its original; the operation has no warning', async () => {
    const { id, op, doc } = await createModel();
    expectOwnedViewerFile(doc);
    expect(doc.conversionWarning).toBeNull();
    expect(op.result).toEqual({ warnings: [] });
    const derived = (await uploads().findOne({ _id: new ObjectId(doc.viewerFileId!) }))!;
    expect(derived).toMatchObject({ state: 'derived', modelId: id, fileType: 'glb', fileName: 'femur.glb' });
    // The original stays the root of the tree (download, textures' modelId) and is unchanged.
    expect(doc.files!.name).toBe('femur.obj');
    const view = await http()
      .get(`/api/models/${id}`)
      .set(await auth('alice-sub'));
    expect(view.body).toMatchObject({
      viewerFileId: doc.viewerFileId,
      conversionWarning: null,
      model: { id: doc.files!.id },
    });
    expectShape('model.yaml#/components/schemas/Model', view.body);
    const opView = await http()
      .get(`/api/operations/${op._id}`)
      .set(await auth('alice-sub'));
    expectShape('common.yaml#/components/schemas/Operation', opView.body);
    expect(opView.body.result).toEqual({ warnings: [] });
  });

  it('downloadModelFile serves the converted GLB and the original; a draft is 404 for a student, published is not', async () => {
    const { id, doc } = await createModel();
    const glb = await download(id, doc.viewerFileId!);
    expect(glb.status).toBe(200);
    expect(glb.headers['content-type']).toBe('model/gltf-binary');
    expect((glb.body as Buffer).subarray(0, 4).toString('latin1')).toBe('glTF');
    const original = await download(id, doc.files!.id);
    expect(original.status).toBe(200);
    expect((original.body as Buffer).equals(gridObj(20))).toBe(true);
    // D7: a draft does not exist for a student, its converted file neither.
    expect((await download(id, doc.viewerFileId!, 'bart-sub', ['student'])).status).toBe(404);
    const pub = await http()
      .post(`/api/models/${id}/publish`)
      .set(await auth('alice-sub'))
      .send({ version: doc.version });
    expect(pub.status).toBe(200);
    expect((await download(id, doc.viewerFileId!, 'bart-sub', ['student'])).status).toBe(200);
    // FILE-019: through another model the same file id is not in the tree → 404.
    const other = await createModel('alice-sub', gridObj(4), 'jiny.obj');
    expect((await download(other.id, doc.viewerFileId!)).status).toBe(404);
  });

  it('a replacement releases and deletes the old converted file in the switch; a delete removes the new one', async () => {
    const { id, doc } = await createModel();
    const oldGlb = doc.viewerFileId!;
    const files = await treeOf('alice-sub', await cleanUpload('alice-sub', 'femur2.obj', gridObj(12)));
    const res = await http()
      .put(`/api/models/${id}`)
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Femur', files, version: doc.version });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    expect((await settle(res.body.id)).state).toBe('succeeded');
    const after = await modelDoc(id);
    expectOwnedViewerFile(after);
    expect(after.viewerFileId).not.toBe(oldGlb);
    expect(after.fileIds).not.toContain(oldGlb);
    expect(await uploads().findOne({ _id: new ObjectId(oldGlb) })).toBeNull();
    expect(await gridFiles().findOne({ _id: new ObjectId(oldGlb) })).toBeNull();
    expect((await download(id, oldGlb)).status).toBe(404);

    const del = await http()
      .delete(`/api/models/${id}?version=${after.version}`)
      .set(await auth('alice-sub'));
    expect(del.status).toBe(204);
    expect(await gridFiles().findOne({ _id: new ObjectId(after.viewerFileId!) })).toBeNull();
    expect(await uploads().countDocuments({ state: 'derived' })).toBe(0);
  });

  it('flag models.conversion off: no conversion, viewerFileId null, the viewer loads the original', async () => {
    flagValues['models.conversion'] = false;
    const { id, op, doc } = await createModel();
    expect(doc.viewerFileId).toBeNull();
    expect(doc.conversionWarning).toBeNull();
    expect(op.result).toEqual({ warnings: [] });
    expect(doc.fileIds).toEqual(expect.arrayContaining([doc.files!.id]));
    expect(await uploads().countDocuments({ state: 'derived' })).toBe(0);
    const view = await http()
      .get(`/api/models/${id}`)
      .set(await auth('alice-sub'));
    // What @mish/3d-viewer's fromModelDetail loads: viewerFileId ?? model.id = the original.
    expect(view.body.viewerFileId ?? view.body.model.id).toBe(doc.files!.id);
  });

  it.each([
    ['over the timeout', { timeoutMs: 1 }, 'TIMEOUT'],
    ['over the memory budget', { maxMemoryMb: 1 }, 'RESOURCE_LIMIT'],
  ] as const)(
    '%s: the step fails, the model keeps its original, the operation and the model carry the warning',
    async (_, limits, reason) => {
      conversion.runner.limits = { ...DEFAULT_LIMITS, ...limits };
      const { id, op, doc } = await createModel('alice-sub', gridObj(150));
      expect(op.state).toBe('succeeded');
      const warning = { code: 'MODEL_CONVERSION_FAILED', params: { reason, fileName: 'femur.obj' } };
      expect(op.result).toEqual({ warnings: [warning] });
      expect(doc).toMatchObject({ processingState: 'ready', viewerFileId: null, conversionWarning: warning });
      expect(doc.files!.name).toBe('femur.obj');
      expect(await uploads().countDocuments({ state: 'derived' })).toBe(0);
      const view = await http()
        .get(`/api/models/${id}`)
        .set(await auth('alice-sub'));
      expectShape('model.yaml#/components/schemas/Model', view.body);
      expect(view.body.conversionWarning).toEqual(warning);
      const opView = await http()
        .get(`/api/operations/${op._id}`)
        .set(await auth('alice-sub'));
      expectShape('common.yaml#/components/schemas/Operation', opView.body);
      // The model can be published from its original.
      const pub = await http()
        .post(`/api/models/${id}/publish`)
        .set(await auth('alice-sub'))
        .send({ version: doc.version });
      expect(pub.status).toBe(200);
    },
  );
});

// -------------------------------------------------------------------------------- 150 MB: the event loop answers

/** Streams a grid OBJ just under the 150 MiB upload limit, never holding it whole. */
function* bigObjLines(side: number): Generator<string> {
  let chunk = '';
  const out = function* (line: string) {
    chunk += line;
    if (chunk.length >= 1 << 20) {
      yield chunk;
      chunk = '';
    }
  };
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      yield* out(`v ${(x / side).toFixed(6)} ${(y / side).toFixed(6)} ${(Math.sin(x * 0.01) * 0.1).toFixed(6)}\n`);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++) yield* out(`vt ${(x / (side - 1)).toFixed(6)} ${(y / (side - 1)).toFixed(6)}\n`);
  for (let i = 0; i < side * side; i++) yield* out('vn 0.000000 0.000000 1.000000\n');
  for (let y = 0; y < side - 1; y++)
    for (let x = 0; x < side - 1; x++) {
      const a = y * side + x + 1;
      const [b, c, d] = [a + 1, a + side, a + side + 1];
      yield* out(`f ${a}/${a}/${a} ${b}/${b}/${b} ${d}/${d}/${d}\nf ${a}/${a}/${a} ${d}/${d}/${d} ${c}/${c}/${c}\n`);
    }
  if (chunk !== '') yield chunk;
}

describe('a 150 MB OBJ converts off the event loop (R29)', () => {
  it('GET /api/health/live answers within 200 ms throughout the conversion', { timeout: ciMs(300_000) }, async () => {
    // The OBJ goes straight into GridFS as a checked upload (the upload path itself is tested with 150 MiB in M2-4).
    const stored = await storeStream(
      t.db,
      Readable.from(bigObjLines(850)),
      { ownerId: 'alice-sub', fileName: 'velky.obj' },
      150 * 1024 * 1024,
    );
    expect(stored.size).toBeGreaterThan(140 * 1024 * 1024);
    await uploads().insertOne({
      _id: stored.id,
      ownerId: 'alice-sub',
      key: 'big-obj-upload',
      fileName: 'velky.obj',
      size: stored.size,
      sha256: stored.sha256,
      fileType: 'obj',
      state: 'clean',
      operationId: 'seed',
      created: new Date(),
      expiresAt: new Date(Date.now() + 3600_000),
      modelId: null,
    });
    const files = await treeOf('alice-sub', stored.id.toHexString());
    // Idle baseline of the probe (R29 reopens at p95 during a conversion > 2 × idle; reported, not asserted).
    const idle: number[] = [];
    for (let i = 0; i < 30; i++) {
      const t0 = performance.now();
      await http().get('/api/health/live');
      idle.push(performance.now() - t0);
    }
    idle.sort((a, b) => a - b);
    const rssBefore = process.memoryUsage().rss;
    const res = await http()
      .post('/api/models')
      .set(await auth('alice-sub'))
      .set('Idempotency-Key', key())
      .send({ name: 'Velký', files });
    expect(res.status).toBe(202);

    const samples: { ms: number; converting: boolean }[] = [];
    let peakRss = rssBefore;
    const started = Date.now();
    // The event loop itself (DEVCR-M2-12 MINOR-1): a 5 ms timer measures how late it fires. A block that started while a
    // conversion ran counts even if the conversion ended inside the block (`wasConverting`), so a conversion on the main
    // thread is always caught, not only when a probe request happens to be in flight.
    const TICK = 5;
    let lastTick = performance.now();
    let wasConverting = false;
    let worstDelay = 0;
    let delaySamples = 0;
    const loop = setInterval(() => {
      const now = performance.now();
      const converting = conversion.runner.active > 0;
      if (converting || wasConverting) {
        worstDelay = Math.max(worstDelay, now - lastTick - TICK);
        delaySamples++;
      }
      wasConverting = converting;
      lastTick = now;
    }, TICK);
    for (;;) {
      const state = (await ops().findOne({ _id: res.body.id }))?.state;
      if (state === 'succeeded' || state === 'failed') break;
      if (Date.now() - started > 240_000) throw new Error('processing did not finish');
      const converting = conversion.runner.active > 0;
      const t0 = performance.now();
      const live = await http().get('/api/health/live');
      samples.push({ ms: performance.now() - t0, converting });
      expect(live.status).toBe(200);
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
      await new Promise((r) => setTimeout(r, 25)); // pacing of the probe, not a wait for a result
    }
    clearInterval(loop);
    const op = await settle(res.body.id);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    const doc = await modelDoc(op.resource!.id);
    expectOwnedViewerFile(doc);
    const during = samples.filter((s) => s.converting);
    const worst = Math.max(...during.map((s) => s.ms));
    const report = process.env['MISH_CONVERSION_REPORT'];
    if (report !== undefined)
      fs.appendFileSync(
        report,
        `${JSON.stringify({
          test: 'health-during-150MB',
          objBytes: stored.size,
          glbBytes: (await gridFiles().findOne({ _id: new ObjectId(doc.viewerFileId!) }))?.length,
          processingMs: Date.now() - started,
          samplesDuringConversion: during.length,
          worstMs: Math.round(worst),
          worstEventLoopDelayMs: Math.round(worstDelay),
          eventLoopSamples: delaySamples,
          idleP95Ms: Math.round(idle[Math.floor(idle.length * 0.95)]!),
          p95Ms: Math.round(during.map((s) => s.ms).sort((a, b) => a - b)[Math.floor(during.length * 0.95)] ?? 0),
          peakRssMb: Math.round(peakRss / 1024 / 1024),
          rssBeforeMb: Math.round(rssBefore / 1024 / 1024),
          maxRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
        })}\n`,
      );
    // The probe really ran while the worker converted (not only before or after it).
    expect(during.length).toBeGreaterThanOrEqual(10);
    expect(delaySamples).toBeGreaterThanOrEqual(50);
    expect(worstDelay).toBeLessThan(ciMs(200));
    expect(worst).toBeLessThan(ciMs(200));
  });
});
