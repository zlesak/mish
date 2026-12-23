import 'reflect-metadata';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import v8 from 'node:v8';
import vm from 'node:vm';
import type { Readable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ObjectId, type GridFSFile } from 'mongodb';
import request from 'supertest';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import {
  JOBS_COLLECTION,
  applyServiceKit,
  ClamdScanner,
  loadMatrix,
  ServiceKitModule,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { MAX_FILE_BYTES } from '@mish/model-files';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { OperationsModule, type OperationResource, type OperationState } from '../../../src/modules/operations';
import {
  FILES_BUCKET,
  MODELS_COLLECTION,
  UPLOADS_COLLECTION,
  type UploadDocument,
} from '../../../src/modules/models/model';
import { MODELS_OPTIONS, modelsOptionsSchema, VIRUS_SCANNER } from '../../../src/modules/models/options';
import { ModelsModule } from '../../../src/modules/models/index';

// The file-check against a REAL clamd (Testcontainers, the image and limits of infra/compose.yaml): EICAR is refused
// and deleted with an audit record, a clean file passes, a stopped clamd makes the step retry (the file stays unusable,
// createModel 409 FILE_SCAN_PENDING) until clamd is back, and a 150 MB file streams through upload and scan without the
// process growing by more than 100 MB. Real models of the old system are scanned when they are on disk (M2-4 Done; times
// in docs/runbooks/local-stack.md).

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

// The `operations` module's collection, read here only to wait for operations.
const OPERATIONS_COLLECTION = 'operations';
interface OperationDocument {
  _id: string;
  state: OperationState;
  resource: OperationResource | null;
  result?: unknown;
  error: { code: string; params?: Record<string, unknown> } | null;
}

const CLAMD_IMAGE = 'clamav/clamav-debian:1.5.5';
// The standard antivirus test string (not malware), split so this source file is not itself detected.
const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');

/** Delegates to the real clamd, or to a port nobody listens on ("clamd stopped"). */
class SwitchableScanner implements VirusScanner {
  target!: VirusScanner;
  down: VirusScanner = new ClamdScanner({ host: '127.0.0.1', port: 9, timeoutMs: 2_000, failuresToOpen: 1_000 });
  stopped = false;
  scan(content: Readable | Buffer, signal?: AbortSignal): Promise<ScanVerdict> {
    return (this.stopped ? this.down : this.target).scan(content, signal);
  }
}

let clamd: StartedTestContainer;
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
let baseUrl: string;
const scanner = new SwitchableScanner();
const log = captureLogger();

beforeAll(async () => {
  [clamd, t, issuer] = await Promise.all([
    new GenericContainer(CLAMD_IMAGE)
      .withEnvironment({
        CLAMD_CONF_StreamMaxLength: '160M',
        CLAMD_CONF_MaxFileSize: '160M',
        CLAMD_CONF_MaxScanSize: '400M',
        CLAMD_CONF_AlertExceedsMax: 'yes',
      })
      .withExposedPorts(3310)
      .withWaitStrategy(Wait.forLogMessage('socket found, clamd started'))
      .withStartupTimeout(280_000)
      .start(),
    testDatabase(inject('mongoUrl')),
    createTestIssuer(),
  ]);
  await runMigrations({ url: withDatabase(inject('mongoUrl'), t.db.databaseName) });
  scanner.target = new ClamdScanner({ host: clamd.getHost(), port: clamd.getMappedPort(3310), timeoutMs: 120_000 });
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({
          MONGO_URL: t.url,
          QUEUE_POLL_MS: '20',
          OUTBOX_POLL_MS: '50',
          CLEANUP_INTERVAL_S: '86400',
        }),
        matrix: loadMatrix(),
        logger: log.logger,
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
    .compile();
  app = applyServiceKit(ref.createNestApplication({ logger: false }));
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});
afterAll(async () => {
  await app?.close();
  await t?.close();
  await clamd?.stop();
});
beforeEach(() => {
  scanner.stopped = false;
});

const auth = async (sub = 'alice-sub') => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles: ['teacher'] })}`,
});
let keyN = 0;
const key = () => `clamd-key-${++keyN}-abcdef`;
const ops = () => t.db.collection<OperationDocument>(OPERATIONS_COLLECTION);
const gridFiles = () => t.db.collection<GridFSFile>(`${FILES_BUCKET}.files`);

async function upload(fileName: string, content: Buffer, idem = key()) {
  return request(app.getHttpServer())
    .post('/api/models/uploads')
    .set(await auth())
    .set('Idempotency-Key', idem)
    .attach('file', content, fileName);
}
async function settle(operationId: string, timeout = ciMs(120_000)): Promise<OperationDocument> {
  await expect
    .poll(async () => (await ops().findOne({ _id: operationId }))?.state, { timeout, interval: 100 })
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
function glb(size: number): Buffer {
  const b = Buffer.alloc(size);
  b.write('glTF', 0, 'latin1');
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(size, 8);
  return b;
}

describe('file-check with a real clamd (R31, T-B4-01..03)', () => {
  it('EICAR → failed MALWARE_DETECTED, the file is not in GridFS, the audit record has the sha256', async () => {
    const res = await upload('eicar.glb', Buffer.from(EICAR));
    expect(res.status).toBe(202);
    const op = await settle(res.body.id);
    expect(op.state).toBe('failed');
    expect(op.error).toMatchObject({ code: 'MALWARE_DETECTED', params: { fileName: 'eicar.glb' } });
    expect(await gridFiles().findOne({ _id: new ObjectId(res.body.resource.id) })).toBeNull();
    const audit = log
      .lines()
      .find((l) => l['event.action'] === 'virus-scan' && l['mish.entity.id'] === res.body.resource.id);
    expect(audit?.['file.hash.sha256']).toMatch(/^[0-9a-f]{64}$/);
    expect(String(audit?.['mish.malware.signature'])).toMatch(/Eicar/i);
  });

  it('a clean file → succeeded (clean)', async () => {
    const res = await upload('organ.glb', glb(4096));
    const op = await settle(res.body.id);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    expect(op.result).toMatchObject({ fileType: 'glb', size: 4096 });
  });

  it('the viewer fixture sample_model.glb (a real GLB in this repo) is clean and typed glb', async () => {
    const content = fs.readFileSync(
      path.resolve(__dirname, '../../../../../packages/3d-viewer/fixtures/sample_model.glb'),
    );
    const op = await settle((await upload('sample_model.glb', content)).body.id);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    expect(op.result).toMatchObject({ fileType: 'glb', size: content.length });
  });

  it('clamd stopped: the step retries (operation running), createModel is 409 FILE_SCAN_PENDING; clamd back → clean', async () => {
    scanner.stopped = true;
    const res = await upload('organ.glb', glb(2048));
    const jobs = t.db.collection<{ kind: string; failures: unknown[] }>('kit_jobs');
    await expect
      .poll(async () => (await jobs.findOne({ 'payload.operationId': res.body.id }))?.failures.length ?? 0, {
        timeout: 20_000,
      })
      .toBeGreaterThan(0);
    expect((await ops().findOne({ _id: res.body.id }))?.state).toBe('running');
    expect(
      (await t.db.collection<UploadDocument>(UPLOADS_COLLECTION).findOne({ _id: new ObjectId(res.body.resource.id) }))
        ?.state,
    ).toBe('checking');
    const create = await request(app.getHttpServer())
      .post('/api/models')
      .set(await auth())
      .set('Idempotency-Key', key())
      .send({ name: 'Lebka', files: { uploadId: res.body.resource.id, fileSenseType: 'MODEL' } });
    expect(create.status).toBe(409);
    expect(create.body.code).toBe('FILE_SCAN_PENDING');
    expect(await t.db.collection(MODELS_COLLECTION).countDocuments()).toBe(0);
    scanner.stopped = false;
    const op = await settle(res.body.id, 60_000);
    expect(op.state).toBe('succeeded');
  });
});

/** Streams a multipart body with one generated file of `size` bytes (never held whole in memory). */
function streamUpload(
  size: number,
  idem: string,
  token: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const boundary = 'm24boundary0000';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="edge.glb"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  const url = new URL('/api/models/uploads', baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': `multipart/form-data; boundary=${boundary}`,
        'Content-Length': String(head.length + size + tail.length),
        Authorization: `Bearer ${token}`,
        'Idempotency-Key': idem,
      },
    });
    req.on('response', (res) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(parts).toString()) }));
    });
    req.on('error', reject);
    const chunk = Buffer.alloc(1024 * 1024);
    const first = glb(12).subarray(0, 12);
    first.writeUInt32LE(size, 8);
    let sent = 0;
    const pump = () => {
      if (sent === 0) req.write(head);
      while (sent < size) {
        const n = Math.min(chunk.length, size - sent);
        const piece = sent === 0 ? Buffer.concat([first, chunk.subarray(12, n)]) : chunk.subarray(0, n);
        sent += n;
        if (!req.write(piece)) return void req.once('drain', pump);
      }
      req.end(tail);
    };
    pump();
  });
}

/**
 * A forced full GC without starting Vitest with --expose-gc: the flag is set at run time and `gc` taken from a fresh
 * context (the documented V8 way); the test's baseline then starts from a collected heap, not from whatever garbage the
 * earlier tests left.
 */
function forceGc(): void {
  v8.setFlagsFromString('--expose-gc');
  (vm.runInNewContext('gc') as () => void)();
}

/**
 * Bound of the peak RSS growth while 150 MiB stream through upload → GridFS (the intent: streamed, never buffered).
 * Unloaded runs grow 25–48 MB; under CPU contention (parallel agents and gate stacks, load average 24–38) the GC falls
 * behind the stream (server and streaming client share this process) and the heap takes one more ~30 MB step: 80–87 MB,
 * on main c5029f4 as much as with M2-12 (M2-12 round 3). Buffering the whole file would add ≥ 150 MiB on top, so
 * 100 MB keeps the margin over the bimodal peak and still fails a buffering upload (mutant in the M2-12 report).
 */
const MAX_UPLOAD_RSS_GROWTH_MB = 100;

describe('150 MB at the limit (nfr.md, M2-4 Done)', () => {
  it('streams through upload and clamd; the process grows by less than 100 MB; a repeat with the key stores nothing new', async () => {
    const token = (await auth()).Authorization.slice('Bearer '.length);
    const idem = key();
    forceGc();
    const baseline = process.memoryUsage().rss;
    let peak = baseline;
    const sampler = setInterval(() => {
      peak = Math.max(peak, process.memoryUsage().rss);
    }, 25);
    const started = Date.now();
    const res = await streamUpload(MAX_FILE_BYTES, idem, token);
    const uploadMs = Date.now() - started;
    clearInterval(sampler);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const growthMb = (peak - baseline) / 1024 / 1024;
    expect(growthMb).toBeLessThan(MAX_UPLOAD_RSS_GROWTH_MB);
    const scanStarted = Date.now();
    const op = await settle(String(res.body['id']), 240_000);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    expect(op.result).toMatchObject({ size: MAX_FILE_BYTES, fileType: 'glb' });
    const again = await streamUpload(MAX_FILE_BYTES, idem, token);
    expect(again.status).toBe(202);
    expect(again.body['id']).toBe(res.body['id']);
    expect(await gridFiles().countDocuments({ length: MAX_FILE_BYTES })).toBe(1);
    const report = process.env['MISH_CLAMD_TIMINGS'];
    if (report !== undefined)
      fs.appendFileSync(
        report,
        `${JSON.stringify({ file: 'generated 150 MB glb', uploadMs, checkMs: Date.now() - scanStarted, rssGrowthMb: Math.round(growthMb) })}\n`,
      );
  });
});

// Real models of the old system (the fixtures the prototype used, #107: not copied into this repo). Set
// MISH_REAL_MODELS_DIR to the old repo's src/test/resources (the default path is used when it exists).
const realDir =
  process.env['MISH_REAL_MODELS_DIR'] ??
  path.resolve(__dirname, '../../../../../../../mishappfrontend/src/test/resources');
const realFiles = fs.existsSync(realDir)
  ? [
      'simple_model.glb',
      'advanced_model/femur.obj',
      'advanced_model/femur.1001.jpg',
      'advanced_model/femur.1001-parts1.jpg',
      'advanced_model/femur.1001-parts2.jpg',
      'advanced_model/femur.1001-parts1.csv',
      'advanced_model/femur.1001-parts2.csv',
    ].filter((f) => fs.existsSync(path.join(realDir, f)))
  : [];

describe.skipIf(realFiles.length === 0)('real models of the old system pass clamd without a false positive', () => {
  it.each(realFiles)('%s', async (file) => {
    const content = fs.readFileSync(path.join(realDir, file));
    const started = Date.now();
    const res = await upload(path.basename(file), content);
    const op = await settle(res.body.id);
    expect(op.state, JSON.stringify(op.error)).toBe('succeeded');
    const report = process.env['MISH_CLAMD_TIMINGS'];
    if (report !== undefined)
      fs.appendFileSync(report, `${JSON.stringify({ file, bytes: content.length, checkMs: Date.now() - started })}\n`);
  });
});
