import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Injectable,
  Module,
  Post,
  Res,
  type INestApplication,
  type OnModuleInit,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import type { Response } from 'express';
import { Collection, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { parse } from 'yaml';
import { z } from 'zod';
import {
  applyServiceKit,
  cellCases,
  CurrentPrincipal,
  defaultMatrixPath,
  JobQueue,
  JOBS_COLLECTION,
  KIT_MONGO,
  LeaseLostError,
  Operation,
  parseMatrix,
  QueueWorker,
  ServiceKitModule,
  ZodBody,
  type CellCase,
  type Principal,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import {
  OperationFailedError,
  OperationsModule,
  OperationsService,
  operationLocation,
  type OperationContext,
  type OperationFailure,
} from '../../../src/modules/operations/index';
import {
  FAILED_OPERATIONS_BATCH,
  FAILED_OPERATIONS_JOB,
  unfinishedOperations,
} from '../../../src/modules/operations/failed-operations';
import { OPERATIONS_COLLECTION, type OperationDocument } from '../../../src/modules/operations/operation';
import { OperationEvents } from '../../../src/modules/operations/operation-events';

// The operations module end to end on a Testcontainers Mongo replica set (W7 Done): a sample operation answers 202 +
// Location, SSE over fetch with Authorization delivers running and succeeded, polling has Retry-After, the bodies match
// docs/api/operations.yaml, every matrix cell of the module's operations is checked over HTTP, and cancel races the
// worker to exactly one terminal state.

// ---------------------------------------------------------------------------------------------------------------- setup

const repoRoot = path.resolve(__dirname, '../../../../..');
// The real matrix plus one test-only operation that starts a sample operation (like ping-items' fixture).
const matrix = parseMatrix(
  fs.readFileSync(defaultMatrixPath(), 'utf8') +
    `
  sample-operation:
    contract: null
    actions:
      start:
        operations: [startSampleOperation]
        cells:
          teacher: { effect: allow }
`,
);

/** What the sample job does next; each test sets it. */
type Script = (ctx: OperationContext<{ name: string }>) => Promise<{ type: 'model'; id: string } | void>;

@Injectable()
class SampleKind implements OnModuleInit {
  script: Script = async () => undefined;
  runs = 0;
  onFailed: (failure: OperationFailure<{ name: string }>) => Promise<void> = async () => undefined;
  onFinished: (operation: OperationFailure<{ name: string }>) => Promise<void> = async () => undefined;
  constructor(private readonly operations: OperationsService) {}
  onModuleInit(): void {
    this.operations.registerKind<{ name: string }>('model-processing', {
      cancellable: true,
      maxAttempts: 2,
      backoffBaseMs: 10,
      run: (ctx) => {
        this.runs++;
        return this.script(ctx);
      },
      onFailed: (failure) => this.onFailed(failure),
      onFinished: (operation) => this.onFinished(operation),
    });
    // A kind that cannot be cancelled, running the same script.
    this.operations.registerKind<{ name: string }>('search-reindex', {
      cancellable: false,
      run: (ctx) => this.script(ctx),
    });
  }
}

@Controller('sample-operations')
class SampleController {
  constructor(
    private readonly operations: OperationsService,
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
  ) {}

  /** How an owning module starts an operation: its data, the operation and the job in one transaction (OPS-001). */
  @Post()
  @HttpCode(202)
  @Operation('startSampleOperation', { idempotency: 'required' })
  async start(
    @Body(new ZodBody(z.strictObject({ name: z.string().min(1) }))) body: { name: string },
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<unknown> {
    const session = this.mongo.startSession();
    try {
      const view = await session.withTransaction(async () => {
        const modelId = `model-${body.name}`;
        await this.mongo
          .db()
          .collection('models_sample')
          .insertOne({ _id: modelId as never }, { session });
        return this.operations.start(session, {
          kind: 'model-processing',
          initiatorId: principal.sub,
          input: { name: body.name },
          resource: { type: 'model', id: modelId },
        });
      });
      res.setHeader('Location', operationLocation(view.id));
      res.setHeader('Retry-After', '1');
      return view;
    } finally {
      await session.endSession();
    }
  }
}

@Module({ imports: [OperationsModule], controllers: [SampleController], providers: [SampleKind] })
class SampleModule {}

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;
let kind: SampleKind;
let baseUrl: string;
const log = captureLogger();

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({
          MONGO_URL: t.url,
          QUEUE_POLL_MS: '20',
          OUTBOX_POLL_MS: '20',
          OPERATION_POLL_S: '1',
          SSE_HEARTBEAT_S: '1',
          SSE_MAX_STREAMS_PER_USER: '2',
          QUEUE_MODEL_PROCESSING_CONCURRENCY: '2',
          QUEUE_MAX_CONCURRENCY: '8',
        }),
        matrix,
        logger: log.logger,
        keys: issuer.keys,
      }),
      OperationsModule,
      SampleModule,
    ],
  }).compile();
  app = applyServiceKit(ref.createNestApplication({ logger: false }));
  app.setGlobalPrefix('api');
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
  kind = app.get(SampleKind);
});
afterAll(async () => {
  await app.close();
  await t.close();
});
beforeEach(async () => {
  kind.script = async () => undefined;
  kind.runs = 0;
  kind.onFailed = async () => undefined;
  kind.onFinished = async () => undefined;
  for (const c of [OPERATIONS_COLLECTION, JOBS_COLLECTION, 'models_sample', 'kit_idempotency'])
    await t.db.collection(c).deleteMany({});
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[] = ['teacher'], expiresIn?: number) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles, ...(expiresIn === undefined ? {} : { expiresIn }) })}`,
});
let keyN = 0;
const startSample = async (sub = 'alice', name = `n${++keyN}`) =>
  http()
    .post('/api/sample-operations')
    .set(await auth(sub))
    .set('Idempotency-Key', `sample-key-${keyN}-${name}`)
    .send({ name });
const ops = () => t.db.collection<OperationDocument>(OPERATIONS_COLLECTION);
const SAMPLE_JOB = 'operation:model-processing';
/** `OperationsService.start` as a module calls it: in a transaction. */
const startInTransaction = async (kindName: 'model-processing' | 'search-reindex', name: string) => {
  const session = app.get<MongoClient>(KIT_MONGO).startSession();
  try {
    return await session.withTransaction(() =>
      app.get(OperationsService).start(session, { kind: kindName, initiatorId: 'alice', input: { name } }),
    );
  } finally {
    await session.endSession();
  }
};
const stateOf = async (id: string) => (await ops().findOne({ _id: id }))?.state;
const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>((r) => (open = r));
  return { open, opened };
};

interface SseEvent {
  id?: string;
  event?: string;
  data?: string;
}
/** fetch with Authorization reading text/event-stream (R16: no EventSource, no token in the URL). */
async function readSse(
  url: string,
  headers: Record<string, string>,
  onEvent: (e: SseEvent, all: SseEvent[]) => void = () => undefined,
): Promise<{
  status: number;
  contentType: string | null;
  headers: Headers;
  events: SseEvent[];
  comments: number;
}> {
  const res = await fetch(url, { headers });
  const events: SseEvent[] = [];
  let comments = 0;
  if (res.body === null || res.status !== 200)
    return { status: res.status, contentType: res.headers.get('content-type'), headers: res.headers, events, comments };
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    let end: number;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (block.startsWith(':')) {
        comments++;
        continue;
      }
      const e: SseEvent = {};
      for (const line of block.split('\n')) {
        const i = line.indexOf(': ');
        const [k, v] = [line.slice(0, i), line.slice(i + 2)];
        if (k === 'id' || k === 'event' || k === 'data') e[k] = v;
      }
      events.push(e);
      onEvent(e, events);
    }
  }
  return { status: res.status, contentType: res.headers.get('content-type'), headers: res.headers, events, comments };
}
const states = (events: SseEvent[]) => events.map((e) => (JSON.parse(e.data ?? '{}') as { state: string }).state);

// ------------------------------------------------------------------------------------------------------ contract (ajv)

const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addFormat('int32', true).addFormat('int64', true);
for (const file of ['common.yaml', 'operations.yaml']) {
  ajv.addSchema({
    $id: `https://mish.test/api/${file}`,
    ...parse(fs.readFileSync(path.join(repoRoot, 'docs/api', file), 'utf8')),
  });
}
const schema = (ref: string) => {
  const v = ajv.getSchema(`https://mish.test/api/${ref}`);
  if (v === undefined) throw new Error(`no schema ${ref}`);
  return v;
};
const expectShape = (ref: string, body: unknown) => {
  const validate = schema(ref);
  expect(validate(body), JSON.stringify(validate.errors)).toBe(true);
};
const OPERATION = 'common.yaml#/components/schemas/Operation';
const PROBLEM = 'common.yaml#/components/schemas/Problem';
const PAGE = 'operations.yaml#/components/schemas/OperationPage';

// ------------------------------------------------------------------------------------------------------------- tests

describe('sample operation: 202 + Location, SSE, polling (OPS-001, OPS-005)', () => {
  it('answers 202 with Location and a queued operation in the contract shape', async () => {
    const g = gate();
    kind.script = () => g.opened;
    const res = await startSample();
    expect(res.status).toBe(202);
    expect(res.headers['location']).toBe(`/api/operations/${res.body.id}`);
    expect(res.headers['retry-after']).toBe('1');
    expect(res.body).toMatchObject({ kind: 'model-processing', state: 'queued', initiatorId: 'alice' });
    expectShape(OPERATION, res.body);
    g.open();
  });

  it('SSE (fetch + Authorization) delivers the current state, running with progress, then succeeded, and closes', async () => {
    const g = gate();
    kind.script = async (ctx) => {
      await ctx.progress(40, 'VIRUS_SCAN');
      await g.opened;
      await ctx.progress(80, 'TEXTURES', { done: 3, total: 4 });
      return { type: 'model', id: 'model-x' };
    };
    const started = await startSample();
    const id = started.body.id as string;
    await expect
      .poll(async () => (await ops().findOne({ _id: id }))?.progress?.step, { timeout: 5_000 })
      .toBe('VIRUS_SCAN');
    const stream = await readSse(`${baseUrl}/api/operations/${id}/events`, await auth('alice'), (e) => {
      if (e.data?.includes('"VIRUS_SCAN"')) g.open();
    });
    expect(stream.status).toBe(200);
    expect(stream.contentType).toMatch(/^text\/event-stream/);
    expect(stream.events.every((e) => e.event === 'operation')).toBe(true);
    const seen = states(stream.events);
    expect(seen[0]).toBe('running');
    expect(seen).toContain('running');
    expect(seen.at(-1)).toBe('succeeded');
    const ids = stream.events.map((e) => Number(e.id));
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
    for (const e of stream.events) expectShape(OPERATION, JSON.parse(e.data!));
    const last = JSON.parse(stream.events.at(-1)!.data!);
    expect(last.resource).toEqual({ type: 'model', id: 'model-x' });
    expect(last.cancellable).toBe(false);
    // #318: the terminal event says 100 % with no stale step, in the same event as the state.
    expect(last.progress).toEqual({ percent: 100 });
    const percents = stream.events.map((e) => JSON.parse(e.data!).progress?.percent ?? 0);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
  });

  it('Last-Event-ID: a reconnect gets only newer states; a finished operation it has seen closes at once', async () => {
    const started = await startSample();
    const id = started.body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('succeeded');
    const all = await readSse(`${baseUrl}/api/operations/${id}/events`, await auth('alice'));
    expect(states(all.events)).toEqual(['succeeded']);
    const resumed = await readSse(`${baseUrl}/api/operations/${id}/events`, {
      ...(await auth('alice')),
      'Last-Event-ID': all.events[0]!.id!,
    });
    expect(resumed.status).toBe(200);
    expect(resumed.events).toEqual([]);
  });

  // #367: the stream keeps its own policy over the kit's default no-store. fetch joins repeated headers with ", ", so
  // the exact value also proves there is only one Cache-Control.
  it('SSE keeps exactly one Cache-Control: no-cache, no-transform (not the default no-store), no X-Powered-By', async () => {
    const started = await startSample();
    const id = started.body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('succeeded');
    const stream = await readSse(`${baseUrl}/api/operations/${id}/events`, await auth('alice'));
    expect(stream.status).toBe(200);
    expect(stream.contentType).toMatch(/^text\/event-stream/);
    expect(stream.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(stream.headers.get('x-powered-by')).toBeNull();
  });

  it('polling: a running operation has Retry-After, a finished one does not', async () => {
    const g = gate();
    kind.script = () => g.opened;
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('running');
    const running = await http()
      .get(`/api/operations/${id}`)
      .set(await auth('alice'));
    expect(running.status).toBe(200);
    expect(running.headers['retry-after']).toBe('1');
    expectShape(OPERATION, running.body);
    g.open();
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('succeeded');
    const done = await http()
      .get(`/api/operations/${id}`)
      .set(await auth('alice'));
    expect(done.headers['retry-after']).toBeUndefined();
    expect(done.body.state).toBe('succeeded');
  });

  it('the SSE stream ends when the token expires (R16), even while the operation runs', async () => {
    const g = gate();
    kind.script = () => g.opened;
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('running');
    const t0 = Date.now();
    const stream = await readSse(`${baseUrl}/api/operations/${id}/events`, await auth('alice', ['teacher'], 2));
    // The token lives 2 s; an open stream would hang until the test times out (#497: scaled for a loaded runner).
    expect(Date.now() - t0).toBeLessThan(ciMs(4_000));
    expect(states(stream.events.filter((e) => e.event === 'operation'))).toEqual(['running']);
    // The last event says why (decision m6): the client reconnects with a fresh token.
    expect(stream.events.at(-1)).toEqual({ event: 'closed', data: '{"reason":"expired"}' });
    expect(await stateOf(id)).toBe('running');
    g.open();
  });

  it('a token valid for 30 days does not close the stream at once (timer clamped below 2^31 ms)', async () => {
    const g = gate();
    kind.script = () => g.opened;
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('running');
    const events = app.get(OperationEvents);
    const stream = readSse(`${baseUrl}/api/operations/${id}/events`, await auth('alice', ['teacher'], 30 * 24 * 3600));
    await expect.poll(() => events.openStreams('alice')).toBe(1);
    await new Promise((r) => setTimeout(r, 300));
    expect(events.openStreams('alice')).toBe(1);
    g.open();
    expect(states((await stream).events).at(-1)).toBe('succeeded');
  });

  it('sends heartbeat comments while nothing changes (T-B2-04)', async () => {
    const g = gate();
    kind.script = () => g.opened;
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('running');
    setTimeout(g.open, 2_300);
    const stream = await readSse(`${baseUrl}/api/operations/${id}/events`, await auth('alice'));
    expect(stream.comments).toBeGreaterThanOrEqual(2);
    expect(states(stream.events).at(-1)).toBe('succeeded');
  });

  it('a user has at most SSE_MAX_STREAMS_PER_USER open streams: a new one closes the oldest (T-B1-05)', async () => {
    const g = gate();
    kind.script = () => g.opened;
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('running');
    const events = app.get(OperationEvents);
    const url = `${baseUrl}/api/operations/${id}/events`;
    const first = readSse(url, await auth('alice'));
    await expect.poll(() => events.openStreams('alice')).toBe(1);
    const second = readSse(url, await auth('alice'));
    await expect.poll(() => events.openStreams('alice')).toBe(2);
    const third = readSse(url, await auth('alice'));
    // Closed by the third, with a last event saying so: the client must not reconnect on its own (decision m6).
    expect((await first).events.map((e) => e.event)).toEqual(['operation', 'closed']);
    expect((await first).events.at(-1)?.data).toBe('{"reason":"superseded"}');
    expect(events.openStreams('alice')).toBe(2);
    g.open();
    const rest = await Promise.all([second, third]);
    // A normal end (terminal state) has no `closed` event.
    for (const r of rest) expect(r.events.some((e) => e.event === 'closed')).toBe(false);
    expect(events.openStreams('alice')).toBe(0);
  });

  it('P-S1: a client that disconnects mid-stream releases its stream at once (timers, listener, slot)', async () => {
    const g = gate();
    kind.script = () => g.opened;
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('running');
    const events = app.get(OperationEvents);
    const ac = new AbortController();
    const res = await fetch(`${baseUrl}/api/operations/${id}/events`, {
      headers: await auth('alice'),
      signal: ac.signal,
    });
    expect(res.status).toBe(200);
    await expect.poll(() => events.openStreams('alice')).toBe(1);
    ac.abort();
    await expect.poll(() => events.openStreams('alice'), { timeout: 3_000 }).toBe(0);
    g.open();
  });

  it('a job that throws OperationFailedError ends failed with the error in Problem shape', async () => {
    kind.script = async () => {
      throw new OperationFailedError({ code: 'VALIDATION_FAILED', errors: [{ code: 'MALWARE_FOUND' }] });
    };
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('failed');
    const res = await http()
      .get(`/api/operations/${id}`)
      .set(await auth('alice'));
    expect(res.body.error).toMatchObject({ code: 'VALIDATION_FAILED', status: 422 });
    expectShape(OPERATION, res.body);
    expect(kind.runs).toBe(1);
  });

  it('a job that keeps crashing is retried, dead-lettered, and the operation ends failed INTERNAL_ERROR', async () => {
    kind.script = async () => {
      throw new Error('textures exploded');
    };
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('failed');
    expect(kind.runs).toBe(2);
    expect((await ops().findOne({ _id: id }))?.error).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect((await t.db.collection(JOBS_COLLECTION).findOne({ kind: SAMPLE_JOB }))?.state).toBe('dead');
  });

  it('progress percent never decreases (OPS-002), step and params are kept', async () => {
    const g = gate();
    kind.script = async (ctx) => {
      await ctx.progress(40, 'TEXTURES');
      await ctx.progress(30, 'TEXTURES', { file: 2 });
      await g.opened;
    };
    const id = (await startSample()).body.id as string;
    await expect
      .poll(async () => (await ops().findOne({ _id: id }))?.progress?.params, { timeout: 5_000 })
      .toEqual({ file: 2 });
    expect((await ops().findOne({ _id: id }))?.progress).toEqual({
      percent: 40,
      step: 'TEXTURES',
      params: { file: 2 },
    });
    g.open();
  });

  it('#318: a succeeded operation reports 100 % and no step, whatever it reported before (or nothing)', async () => {
    const view = async (id: string) =>
      (
        await http()
          .get(`/api/operations/${id}`)
          .set(await auth('alice'))
      ).body;
    // Stopped short of 100 with a step and params, as model processing (90 SAVE) or chapter import (85 CHAPTER) do.
    kind.script = async (ctx) => {
      await ctx.progress(90, 'SAVE', { file: 2 });
    };
    const stepped = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(stepped), { timeout: 5_000 }).toBe('succeeded');
    expect((await ops().findOne({ _id: stepped }))?.progress).toEqual({ percent: 100 });
    const body = await view(stepped);
    expect(body.progress).toEqual({ percent: 100 });
    expectShape(OPERATION, body);
    // Could not estimate (null, as search reindex), or never reported anything.
    kind.script = async (ctx) => {
      await ctx.progress(null, 'INDEXING');
    };
    const unknown = (await startSample()).body.id as string;
    kind.script = async () => undefined;
    const silent = (await startSample()).body.id as string;
    for (const id of [unknown, silent]) {
      await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('succeeded');
      expect((await view(id)).progress).toEqual({ percent: 100 });
    }
  });

  it('#318: a late progress report after succeeded changes nothing (stays 100 %, seq unchanged)', async () => {
    let kept: OperationContext<{ name: string }> | undefined;
    kind.script = async (ctx) => {
      kept = ctx;
    };
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('succeeded');
    const before = await ops().findOne({ _id: id });
    expect(before?.progress).toEqual({ percent: 100 });
    await kept!.progress(50, 'LATE');
    const after = await ops().findOne({ _id: id });
    expect(after?.progress).toEqual({ percent: 100 });
    expect(after?.seq).toBe(before?.seq);
  });

  it('#318: an operation finished when created (startFinished) reports 100 % too', async () => {
    const operations = app.get(OperationsService);
    const created = await operations.startFinished(undefined, { kind: 'model-processing', initiatorId: 'alice' });
    expect(created.progress).toEqual({ percent: 100 });
    expect((await ops().findOne({ _id: created.id }))?.progress).toEqual({ percent: 100 });
  });

  it('#318: failed operations keep their last progress (final failure and dead letter)', async () => {
    kind.script = async (ctx) => {
      await ctx.progress(40, 'VIRUS_SCAN', { file: 1 });
      throw new OperationFailedError({ code: 'VALIDATION_FAILED', errors: [{ code: 'MALWARE_FOUND' }] });
    };
    const rejected = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(rejected), { timeout: 5_000 }).toBe('failed');
    expect((await ops().findOne({ _id: rejected }))?.progress).toEqual({
      percent: 40,
      step: 'VIRUS_SCAN',
      params: { file: 1 },
    });
    kind.script = async (ctx) => {
      await ctx.progress(60, 'TEXTURES');
      throw new Error('textures exploded');
    };
    const crashed = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(crashed), { timeout: 5_000 }).toBe('failed');
    expect((await ops().findOne({ _id: crashed }))?.progress).toEqual({ percent: 60, step: 'TEXTURES' });
  });

  it('start needs the module’s session: an operation and its job cannot be written apart (#522)', () => {
    // Checked by `typecheck`, never run.
    const withoutSession = (operations: OperationsService) =>
      // @ts-expect-error the session is required
      operations.start(undefined, { kind: 'model-processing', initiatorId: 'alice', input: {} });
    expect(withoutSession).toBeTypeOf('function');
  });

  it('the operation and its job commit with the module’s data: a rolled-back start leaves neither', async () => {
    const operations = app.get(OperationsService);
    const mongo = app.get<MongoClient>(KIT_MONGO);
    const session = mongo.startSession();
    await expect(
      session.withTransaction(async () => {
        await operations.start(session, { kind: 'model-processing', initiatorId: 'alice', input: { name: 'x' } });
        throw new Error('module rule failed');
      }),
    ).rejects.toThrow('module rule failed');
    await session.endSession();
    expect(await ops().countDocuments()).toBe(0);
    expect(await t.db.collection(JOBS_COLLECTION).countDocuments({ kind: SAMPLE_JOB })).toBe(0);
  });

  it('the same Idempotency-Key starts the operation once (OPS-006)', async () => {
    const headers = { ...(await auth('alice')), 'Idempotency-Key': 'once-once' };
    const a = await http().post('/api/sample-operations').set(headers).send({ name: 'once' });
    const b = await http().post('/api/sample-operations').set(headers).send({ name: 'once' });
    expect(b.status).toBe(202);
    expect(b.body.id).toBe(a.body.id);
    expect(b.headers['location']).toBe(a.headers['location']);
    expect(b.headers['idempotent-replay']).toBe('true');
    expect(await ops().countDocuments()).toBe(1);
    expect(await t.db.collection('models_sample').countDocuments()).toBe(1);
  });
});

describe('model-processing concurrency and terminal states', () => {
  it('never runs more model-processing operations at once than QUEUE_MODEL_PROCESSING_CONCURRENCY (and does use it)', async () => {
    let now = 0;
    let peak = 0;
    // The jobs hold until all six operations are started, so the queue has more work than the limit whatever the
    // runner's speed: on a loaded CI runner a 60 ms job used to end before the next start arrived (peak 1, W10 CI).
    const allStarted = gate();
    kind.script = async () => {
      peak = Math.max(peak, ++now);
      await allStarted.opened;
      await new Promise((r) => setTimeout(r, 60));
      now--;
    };
    const ids: string[] = [];
    try {
      for (let i = 0; i < 6; i++) ids.push((await startSample('alice', `conc${i}`)).body.id as string);
      // The limit is used: two run at once while four wait…
      await expect.poll(() => now, { timeout: 3_000 }).toBeGreaterThanOrEqual(2);
      // …and not exceeded: several poll intervals (QUEUE_POLL_MS 20) pass without a third worker taking a job.
      await new Promise((r) => setTimeout(r, 200));
      expect(now).toBe(2);
    } finally {
      // Never leave held jobs behind for the next test, also when an assertion above failed.
      allStarted.open();
    }
    for (const id of ids) await expect.poll(() => stateOf(id), { timeout: ciMs(10_000) }).toBe('succeeded');
    expect(peak).toBe(2);
  });

  it('a late duplicate job of a finished operation that dead-letters does not change its terminal state (OPS-002)', async () => {
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('succeeded');
    const before = await ops().findOne({ _id: id });
    // E.g. a job taken over after a lost lease: attempts already used up, so it dead-letters at once (onDead → failed).
    await t.db.collection(JOBS_COLLECTION).insertOne({
      _id: 'dup-job' as never,
      kind: 'operation:model-processing',
      payload: { operationId: id, input: { name: 'dup' } },
      state: 'running',
      attempts: 2,
      runAt: new Date(),
      leaseUntil: new Date(Date.now() - 1),
      leaseOwner: 'dead-worker',
      correlationId: 'c',
      createdAt: new Date(),
      updatedAt: new Date(),
      failures: [],
    });
    await expect
      .poll(async () => (await t.db.collection(JOBS_COLLECTION).findOne({ _id: 'dup-job' as never }))?.state, {
        timeout: 5_000,
      })
      .toBe('dead');
    expect(await ops().findOne({ _id: id })).toEqual(before);
  });
});

describe('fencing (DEVCR M2)', () => {
  it('an attempt that lost its lease cannot write the operation’s outcome: the attempt that took over decides', async () => {
    let finished = false;
    kind.script = async () => {
      // Another worker took the job over while this attempt was paused.
      await t.db
        .collection(JOBS_COLLECTION)
        .updateOne({ kind: 'operation:model-processing' }, { $set: { leaseOwner: 'other-worker' } });
      finished = true;
      return { type: 'model', id: 'stale' };
    };
    const id = (await startSample()).body.id as string;
    await expect.poll(() => finished, { timeout: 5_000 }).toBe(true);
    await new Promise((r) => setTimeout(r, 200));
    const doc = await ops().findOne({ _id: id });
    expect(doc?.state).toBe('running');
    expect(doc?.resource?.id).not.toBe('stale');
    const job = await t.db.collection(JOBS_COLLECTION).findOne({ kind: 'operation:model-processing' });
    expect(job?.['leaseOwner']).toBe('other-worker');
  });
});

describe('cancel (OPS-004, decision W7-B)', () => {
  it('queued → cancelled at once, the job then does nothing', async () => {
    const operations = app.get(OperationsService);
    // Hold the job back so the operation is certainly still queued when the cancel arrives (deterministic).
    const mongo = app.get<MongoClient>(KIT_MONGO);
    const session = mongo.startSession();
    const view = await session.withTransaction(async () => {
      const v = await operations.start(session, {
        kind: 'model-processing',
        initiatorId: 'alice',
        input: { name: 'q' },
      });
      await mongo
        .db()
        .collection(JOBS_COLLECTION)
        .updateOne({ 'payload.operationId': v.id }, { $set: { runAt: new Date(Date.now() + 3_600_000) } }, { session });
      return v;
    });
    await session.endSession();
    const res = await http()
      .post(`/api/operations/${view.id}/cancel`)
      .set(await auth('alice'));
    expect(res.status).toBe(202);
    expect(res.body.state).toBe('cancelled');
    expect(res.body.progress).toBeNull(); // #318: only succeeded reports 100 %
    expectShape(OPERATION, res.body);
    // Release the job: it finds a terminal operation and does nothing.
    await t.db
      .collection(JOBS_COLLECTION)
      .updateOne({ 'payload.operationId': view.id }, { $set: { runAt: new Date() } });
    await expect
      .poll(
        async () => (await t.db.collection(JOBS_COLLECTION).findOne({ 'payload.operationId': view.id }))?.['state'],
        {
          timeout: 5_000,
        },
      )
      .toBe('succeeded');
    expect(kind.runs).toBe(0);
    expect(await stateOf(view.id)).toBe('cancelled');
  });

  it('running → cancel requested (202), the job sees the signal, compensates and the operation is cancelled', async () => {
    let compensated = false;
    kind.script = async (ctx) => {
      await ctx.progress(10, 'VIRUS_SCAN');
      await new Promise<void>((_, reject) =>
        ctx.signal.addEventListener(
          'abort',
          () => {
            compensated = true; // e.g. delete the uploaded files (OPS-004)
            reject(ctx.signal.reason);
          },
          { once: true },
        ),
      );
    };
    const id = (await startSample()).body.id as string;
    await expect
      .poll(async () => (await ops().findOne({ _id: id }))?.progress?.step, { timeout: 5_000 })
      .toBe('VIRUS_SCAN');
    const res = await http()
      .post(`/api/operations/${id}/cancel`)
      .set(await auth('alice'));
    expect(res.status).toBe(202);
    expect(res.body.state).toBe('running');
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('cancelled');
    expect(compensated).toBe(true);
    // A cancelled operation keeps where it stopped (#318: only succeeded reports 100 %).
    expect((await ops().findOne({ _id: id }))?.progress).toEqual({ percent: 10, step: 'VIRUS_SCAN' });
    // Repeated cancel is idempotent.
    const again = await http()
      .post(`/api/operations/${id}/cancel`)
      .set(await auth('alice'));
    expect(again.status).toBe(202);
    expect(again.body.state).toBe('cancelled');
  });

  it('a finished operation → 409 OPERATION_FINISHED from the initiator (not 403)', async () => {
    const id = (await startSample()).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('succeeded');
    const res = await http()
      .post(`/api/operations/${id}/cancel`)
      .set(await auth('alice'));
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'OPERATION_FINISHED', type: '/problems/operation-finished' });
    expectShape(PROBLEM, res.body);
  });

  it('race: cancels in flight while a signal-honouring job finishes, at staggered moments → one terminal state, invariants hold (DEVCR m3)', async () => {
    const outcomes = new Map<string, number>();
    for (let i = 0; i < 40; i++) {
      const g = gate();
      // The job honours its signal: a cancel that comes first really cancels it.
      kind.script = (ctx) =>
        Promise.race([
          g.opened,
          new Promise<never>((_, reject) =>
            ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true }),
          ),
        ]);
      const id = (await startSample('alice', `race${i}`)).body.id as string;
      await expect.poll(() => stateOf(id), { timeout: 5_000 }).toBe('running');
      const headers = await auth('alice');
      const cancels = Promise.all([0, 1, 2].map(() => http().post(`/api/operations/${id}/cancel`).set(headers)));
      // The job finishes 0–9 ms after the cancels were sent (a real race); every fifth run only after the cancels were
      // answered, so the cancel surely wins. A fixed 50 ms was not "surely" on a loaded CI runner, where the cancels
      // took longer than that to arrive and the cancelling path was never taken (W10 CI).
      const cancelWins = i % 5 === 0;
      if (!cancelWins) setTimeout(g.open, (i * 7) % 10);
      const responses = await cancels;
      if (cancelWins) g.open();
      await expect.poll(() => stateOf(id), { timeout: 5_000 }).toMatch(/^(succeeded|cancelled)$/);
      const doc = (await ops().findOne({ _id: id }))!;
      for (const r of responses) {
        expect([202, 409]).toContain(r.status);
        // 409 OPERATION_FINISHED only when the job won; a cancelled operation never answered 409.
        if (r.status === 409) expect(doc.state).toBe('succeeded');
      }
      // cancelled ⇒ some cancel was accepted.
      if (doc.state === 'cancelled') expect(responses.some((r) => r.status === 202)).toBe(true);
      // The terminal state stays: no later write changes it.
      await new Promise((r) => setTimeout(r, 30));
      const later = (await ops().findOne({ _id: id }))!;
      expect([later.state, later.seq, later.finished]).toEqual([doc.state, doc.seq, doc.finished]);
      const key = `${doc.state}:${responses
        .map((r) => r.status)
        .sort()
        .join(',')}`;
      outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
    }
    // The cancelling path is exercised (the slow runs guarantee it); which way the close races go depends on timing,
    // the invariants above hold for every one of them.
    expect([...outcomes.keys()].some((k) => k.startsWith('cancelled:'))).toBe(true);
    log.logger.info({ 'mish.test.outcomes': Object.fromEntries(outcomes) }, 'cancel race outcomes');
  }, 120_000);
});

describe('listOperations (filter, OPS-003)', () => {
  it('a user sees only their own operations, an admin all; page shape per contract; bad query → 400', async () => {
    await startSample('alice');
    await startSample('alice');
    await startSample('bob');
    const alice = await http()
      .get('/api/operations?size=10')
      .set(await auth('alice'));
    expect(alice.status).toBe(200);
    expectShape(PAGE, alice.body);
    expect(alice.body.total).toBe(2);
    expect(alice.body.elements.every((o: { initiatorId: string }) => o.initiatorId === 'alice')).toBe(true);
    const admin = await http()
      .get('/api/operations')
      .set(await auth('carol', ['admin']));
    expect(admin.body.total).toBe(3);
    const filtered = await http()
      .get('/api/operations?kind=search-reindex')
      .set(await auth('carol', ['admin']));
    expect(filtered.body.total).toBe(0);
    const bad = await http()
      .get('/api/operations?size=1000')
      .set(await auth('alice'));
    expect(bad.status).toBe(400);
    expectShape(PROBLEM, bad.body);
    const badId = await http()
      .get('/api/operations/not%20an%20id')
      .set(await auth('alice'));
    expect(badId.status).toBe(400);
  });
});

// --------------------------------------------------------------------------------------------- generated matrix cells

/** Seeds operation op-1 with the case's facts: initiator, and a finished operation when cancellable does not hold. */
async function seed(c: CellCase, sub: string): Promise<void> {
  const facts = c.resource(sub);
  const cancellable = facts.conditions?.['cancellable'] !== false;
  await ops().insertOne({
    _id: 'op-1',
    kind: 'model-processing',
    state: c.operationId === 'cancelOperation' && cancellable ? 'running' : 'succeeded',
    progress: null,
    resource: null,
    error: null,
    kindCancellable: true,
    cancelRequested: false,
    initiatorId: facts.initiatorId ?? 'someone-else',
    created: new Date(),
    updated: null,
    finished: null,
    seq: 1,
  });
}

async function seedAndCall(c: CellCase) {
  const sub = `${c.role}-sub`;
  await seed(c, sub);
  const headers = await auth(sub, [c.role]);
  const doc = await ops().findOne({ _id: 'op-1' });
  const res =
    c.operationId === 'getOperation'
      ? await http().get('/api/operations/op-1').set(headers)
      : c.operationId === 'streamOperationEvents'
        ? await http().get('/api/operations/op-1/events').set(headers)
        : await http().post('/api/operations/op-1/cancel').set(headers);
  return { doc, res };
}

const moduleOps = ['getOperation', 'streamOperationEvents', 'cancelOperation'];
const cases = moduleOps.flatMap((op) => cellCases(matrix, op, { writeStepConditions: ['cancellable'] }));

describe('operations: every matrix cell over HTTP (generated)', () => {
  it.each(cases.filter((c) => c.shadowedBy === undefined).map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const before = await seedAndCall(c);
    const res = before.res;
    if (c.expected.allowed) {
      expect(res.status).toBeLessThan(300);
      return;
    }
    expect(res.status).toBe(c.expected.status);
    expect(res.body.code).toBe(
      c.expected.status === 404 ? 'NOT_FOUND' : c.expected.status === 409 ? 'OPERATION_FINISHED' : 'NOT_PERMITTED',
    );
    // A refused call changes nothing (AUTH-011).
    expect(await ops().findOne({ _id: 'op-1' })).toEqual(before.doc);
  });

  // Not observable on its own: another action of the operation allows the caller (e.g. admin reads a foreign operation
  // through read-others). Assert that outcome instead of skipping the case (DEVCR NIT).
  it.each(
    cases.filter((c) => c.shadowedBy !== undefined).map((c) => [`${c.name} → allowed by ${c.shadowedBy}`, c] as const),
  )('%s', async (_, c) => {
    expect((await seedAndCall(c)).res.status).toBeLessThan(300);
  });

  it('a non-initiator student or teacher gets the same 404 for read and cancel (D7: no existence leak)', async () => {
    await seed(
      cases.find((c) => c.operationId === 'getOperation')!,
      'nobody',
    );
    for (const role of ['student', 'teacher']) {
      const headers = await auth(`${role}-other`, [role]);
      const read = await http().get('/api/operations/op-1').set(headers);
      const cancel = await http().post('/api/operations/op-1/cancel').set(headers);
      const missing = await http().post('/api/operations/op-404/cancel').set(headers);
      expect([read.status, cancel.status, missing.status]).toEqual([404, 404, 404]);
      expect({ ...cancel.body, instance: undefined }).toEqual({ ...missing.body, instance: undefined });
    }
  });

  it('anonymous gets 401 on every operations route (AUTH-017)', async () => {
    for (const r of [
      http().get('/api/operations'),
      http().get('/api/operations/op-1'),
      http().get('/api/operations/op-1/events'),
      http().post('/api/operations/op-1/cancel'),
    ]) {
      expect((await r).status).toBe(401);
    }
  });

  it('covers every cell of the module’s actions, including the write-step 409 cases', () => {
    const covered = new Set(cases.map((c) => `${c.action}/${c.role}`));
    expect(covered).toEqual(
      new Set(
        ['operation.read-own', 'operation.read-others', 'operation.cancel-own', 'operation.cancel-others'].flatMap(
          (a) => ['student', 'teacher', 'admin'].map((r) => `${a}/${r}`),
        ),
      ),
    );
    expect(cases.filter((c) => !c.expected.allowed && c.expected.status === 409).length).toBeGreaterThan(0);
  });
});

describe('cancel check of a running operation (#520)', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => void unhandled.push(reason);
  /** Cancel check queries so far; while `failing` they reject, as during a Mongo outage. */
  let checks = 0;
  let failing = false;
  const warnings = () => log.lines().filter((l) => l['message'] === 'cancel check failed').length;

  beforeEach(() => {
    unhandled.length = 0;
    checks = 0;
    failing = false;
    process.on('unhandledRejection', onUnhandled);
    const findOne = Collection.prototype.findOne;
    vi.spyOn(Collection.prototype, 'findOne').mockImplementation(function (this: Collection, ...args: unknown[]) {
      const options = args[1] as { projection?: Record<string, unknown> } | undefined;
      if (options?.projection?.['cancelRequested'] !== undefined) {
        checks++;
        if (failing) return Promise.reject(new Error('mongo is down'));
      }
      return Reflect.apply(findOne, this, args) as Promise<never>;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    process.off('unhandledRejection', onUnhandled);
  });

  /** Starts an operation whose job holds until `done` or the abort of its signal. */
  const startHeld = async (kindName: 'model-processing' | 'search-reindex' = 'model-processing') => {
    const done = gate();
    let context: OperationContext<{ name: string }> | undefined;
    kind.script = async (ctx) => {
      context = ctx;
      await Promise.race([done.opened, new Promise((r) => ctx.signal.addEventListener('abort', r))]);
      ctx.signal.throwIfAborted();
    };
    const view = await startInTransaction(kindName, 'held');
    await expect.poll(() => context, { timeout: ciMs(5_000) }).toBeDefined();
    return { id: view.id, done, context: context! };
  };
  /** Longer than one poll interval. */
  const pollPasses = () => new Promise((r) => setTimeout(r, 1_300));
  /** A cancel request made by another process: no in-process notification, only the poll can see it. */
  const cancelElsewhere = (id: string) => ops().updateOne({ _id: id }, { $set: { cancelRequested: true } });

  it('a failing query is logged, not left unhandled, and the operation finishes', async () => {
    failing = true;
    const before = warnings();
    const { id, done, context } = await startHeld();
    await context.progress(10); // the subscription's check
    await pollPasses(); // the poll's check
    done.open();
    await expect.poll(() => stateOf(id), { timeout: ciMs(5_000) }).toBe('succeeded');
    expect(unhandled).toEqual([]);
    expect(warnings() - before).toBeGreaterThanOrEqual(2);
  });

  it('a later successful check still cancels after failed ones', async () => {
    failing = true;
    const { id } = await startHeld();
    await cancelElsewhere(id);
    await pollPasses();
    expect(checks).toBeGreaterThanOrEqual(1);
    expect(await stateOf(id)).toBe('running');
    failing = false;
    await expect.poll(() => stateOf(id), { timeout: ciMs(5_000) }).toBe('cancelled');
    expect(unhandled).toEqual([]);
  });

  it('a request made by another process is found by the poll, and the checks stop with the operation', async () => {
    const { id } = await startHeld();
    await cancelElsewhere(id);
    await expect.poll(() => stateOf(id), { timeout: ciMs(5_000) }).toBe('cancelled');
    const after = checks;
    await pollPasses();
    expect(checks).toBe(after);
  });

  it('a kind that cannot be cancelled is never checked', async () => {
    const { id, done, context } = await startHeld('search-reindex');
    await context.progress(10);
    await pollPasses();
    done.open();
    await expect.poll(() => stateOf(id), { timeout: ciMs(5_000) }).toBe('succeeded');
    expect(checks).toBe(0);
  });
});

/** A queued operation written directly, without a job. */
const operationDocument = (id: string): OperationDocument => ({
  _id: id,
  kind: 'model-processing',
  state: 'queued',
  progress: null,
  resource: null,
  error: null,
  kindCancellable: true,
  cancelRequested: false,
  initiatorId: 'alice',
  created: new Date(),
  updated: null,
  finished: null,
  seq: 1,
});

// Each test starts an app of its own: more than the default 5 s on a loaded machine.
describe('the periodic check is scheduled at startup (#522)', { timeout: 60_000 }, () => {
  /** A second app of the sample module on its own database, with one operation whose job is gone. */
  async function startApp(workers: 'true' | 'false') {
    const database = await testDatabase(inject('mongoUrl'));
    await database.db.collection<OperationDocument>(OPERATIONS_COLLECTION).insertOne(operationDocument('left-behind'));
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({
          config: testConfig({ MONGO_URL: database.url, QUEUE_POLL_MS: '20', WORKERS_ENABLED: workers }),
          matrix,
          logger: captureLogger().logger,
          keys: issuer.keys,
        }),
        OperationsModule,
        SampleModule,
      ],
    }).compile();
    const second = ref.createNestApplication({ logger: false });
    await second.init();
    return {
      db: database.db,
      close: async () => {
        await second.close();
        await database.close();
      },
    };
  }

  it('with workers on, an abandoned operation ends without anyone asking for the check', async () => {
    const started = await startApp('true');
    try {
      await expect
        .poll(
          async () =>
            (await started.db.collection<OperationDocument>(OPERATIONS_COLLECTION).findOne({ _id: 'left-behind' }))
              ?.state,
          { timeout: ciMs(10_000) },
        )
        .toBe('failed');
    } finally {
      await started.close();
    }
  });

  it('with workers off, nothing is scheduled', async () => {
    const every = vi.spyOn(QueueWorker.prototype, 'every');
    const started = await startApp('false');
    try {
      expect(every).not.toHaveBeenCalled();
    } finally {
      every.mockRestore();
      await started.close();
    }
  });
});

describe('a kind that ends its operation in its own transaction (#566)', () => {
  const written = () => t.db.collection('models_sample').countDocuments({ _id: 'work' as never });
  const jobOf = async (id: string) =>
    (await t.db.collection<{ _id: string; state: string }>(JOBS_COLLECTION).findOne({ _id: id }))?.state;
  /** The kind's transaction: its own write and the final state. */
  const work = async (ctx: OperationContext<{ name: string }>, end: 'succeed' | 'fail') => {
    const session = ctx.client.startSession();
    try {
      await session.withTransaction(async () => {
        await ctx.db.collection('models_sample').insertOne({ _id: 'work' as never }, { session });
        if (end === 'succeed') await ctx.succeed(session, { result: { n: 1 } });
        else await ctx.fail(session, { code: 'VALIDATION_FAILED' });
      });
    } finally {
      await session.endSession();
    }
  };

  it.each([
    ['succeed', 'succeeded'],
    ['fail', 'failed'],
  ] as const)('%s: the state is stored with the work, and listeners hear of it', async (end, state) => {
    let id = '';
    const heard: (string | undefined)[] = [];
    let off: () => void = () => undefined;
    kind.script = async (ctx) => {
      id = ctx.operationId;
      off = app.get(OperationsService).onChange(id, () => void stateOf(id).then((s) => heard.push(s)));
      await work(ctx, end);
    };
    await startSample();
    await expect.poll(() => heard).toContain(state);
    off();
    expect(await written()).toBe(1);
    await expect.poll(() => jobOf(id)).toBe('succeeded');
  });

  it('an operation that already ended refuses it: the work is rolled back', async () => {
    let refused: unknown;
    kind.script = async (ctx) => {
      await ops().updateOne({ _id: ctx.operationId }, { $set: { state: 'failed' } });
      refused = await work(ctx, 'succeed').catch((e: unknown) => e);
    };
    await startSample();
    await expect.poll(() => String(refused)).toMatch(/already ended/);
    expect(await written()).toBe(0);
  });

  it.each(['succeed', 'fail'] as const)(
    '%s of a job that lost its lease is refused: nothing is written',
    async (end) => {
      let refused: unknown;
      kind.script = async (ctx) => {
        await t.db
          .collection<{ _id: string }>(JOBS_COLLECTION)
          .updateOne(
            { _id: ctx.operationId },
            { $set: { leaseOwner: 'another-worker', leaseUntil: new Date(Date.now() + 600_000) } },
          );
        refused = await work(ctx, end).then(
          () => 'committed',
          (e: unknown) => e,
        );
        throw refused;
      };
      const id = (await startSample()).body.id as string;
      await expect.poll(() => refused, { timeout: ciMs(10_000) }).toBeDefined();
      expect(refused).toBeInstanceOf(LeaseLostError);
      expect(await written()).toBe(0);
      expect(await stateOf(id)).toBe('running');
      await app.get(QueueWorker).idle();
    },
  );

  it('a clean-up that always throws: the job dies with its alert, tried once more there, the result stays', async () => {
    let calls = 0;
    kind.onFinished = async () => {
      calls++;
      throw new Error('files are unreachable');
    };
    const id = (await startSample()).body.id as string;
    await expect.poll(() => jobOf(id), { timeout: ciMs(10_000) }).toBe('dead');
    await app.get(QueueWorker).idle();
    // After the final write, on the repeated job, and from the dead-letter.
    expect(calls).toBe(3);
    expect(await stateOf(id)).toBe('succeeded');
    const lines = log.lines().filter((l) => l['mish.job.id'] === id);
    expect(lines.some((l) => l['event.action'] === 'dead-letter')).toBe(true);
  });

  it('a handler that finishes over its time limit leaves no dead job', async () => {
    const kinds = (app.get(QueueWorker) as unknown as { kinds: Map<string, { timeoutMs: number }> }).kinds;
    const registration = kinds.get(SAMPLE_JOB)!;
    const { timeoutMs } = registration;
    registration.timeoutMs = 50;
    try {
      kind.script = async (ctx) => {
        // On a slow machine the limit is over before the handler starts: then no event comes any more.
        if (ctx.signal.aborted) return;
        await new Promise<void>((r) => ctx.signal.addEventListener('abort', () => r(), { once: true }));
      };
      const id = (await startSample()).body.id as string;
      await expect.poll(() => jobOf(id), { timeout: ciMs(10_000) }).toBe('succeeded');
      expect(await stateOf(id)).toBe('succeeded');
      // The one attempt counts as done, not as a failure that a retry then tidied up.
      const job = await t.db.collection<{ _id: string }>(JOBS_COLLECTION).findOne({ _id: id });
      expect(job).toMatchObject({ attempts: 1, failures: [] });
    } finally {
      registration.timeoutMs = timeoutMs;
    }
  });
});

describe('operations no attempt will finish (#522)', () => {
  const jobs = () => t.db.collection<{ _id: string; kind: string; state: string }>(JOBS_COLLECTION);
  const sweep = () => app.get(JobQueue).enqueue({ kind: FAILED_OPERATIONS_JOB, payload: {} });
  const swept = () =>
    expect
      .poll(() => jobs().countDocuments({ kind: FAILED_OPERATIONS_JOB, state: { $ne: 'succeeded' } }), {
        timeout: ciMs(10_000),
      })
      .toBe(0);
  const crash = () => {
    kind.script = async () => {
      throw new Error('boom');
    };
  };
  const start = async () => (await startSample()).body.id as string;
  /**
   * The job is `dead` before its dead-letter has run the clean-up: a test that changes the clean-up or the job after
   * a failing one waits for this failure instead, or the dead-letter still in flight may do what the test expects of the check.
   */
  const deadLetterFailed = (id: string) =>
    expect
      .poll(() => log.lines().some((l) => l['message'] === 'onDead hook failed' && l['mish.job.id'] === id), {
        timeout: ciMs(10_000),
      })
      .toBe(true);

  it('the dead-letter runs the kind’s clean-up with the operation and its input, before failed', async () => {
    const seen: (OperationFailure<{ name: string }> & { stateThen: string | undefined })[] = [];
    kind.onFailed = async (failure) => {
      seen.push({ ...failure, stateThen: await stateOf(failure.operationId) });
    };
    crash();
    const id = (await startSample('alice', 'hook')).body.id as string;
    await expect.poll(() => stateOf(id), { timeout: ciMs(5_000) }).toBe('failed');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      operationId: id,
      payload: { name: 'hook' },
      stateThen: 'running',
    });
  });

  it('a clean-up that fails leaves the operation unfinished; the check repeats it until it passes', async () => {
    let failing = true;
    let calls = 0;
    kind.onFailed = async () => {
      calls++;
      if (failing) throw new Error('mongo is down');
    };
    crash();
    const id = await start();
    await deadLetterFailed(id);
    await sweep();
    await swept();
    expect(calls).toBe(2);
    expect(await stateOf(id)).toBe('running');
    expect(log.lines().some((l) => l['event.action'] === 'operation-cleanup-failed')).toBe(true);
    failing = false;
    await sweep();
    await expect.poll(() => stateOf(id), { timeout: ciMs(10_000) }).toBe('failed');
    expect(calls).toBe(3);
  });

  it('the check ends a dead job’s operation with the reason the job recorded (a timeout)', async () => {
    kind.onFailed = async () => {
      throw new Error('mongo is down');
    };
    crash();
    const id = await start();
    await deadLetterFailed(id);
    await t.db
      .collection(JOBS_COLLECTION)
      .updateOne(
        { _id: id as never },
        { $set: { failures: [{ attempt: 2, at: new Date(), error: 'JobTimeoutError: job attempt exceeded 5 ms' }] } },
      );
    kind.onFailed = async () => undefined;
    // Two processes at once.
    await Promise.all([sweep(), sweep()]);
    await expect.poll(() => stateOf(id), { timeout: ciMs(10_000) }).toBe('failed');
    expect((await ops().findOne({ _id: id }))?.error).toMatchObject({ code: 'OPERATION_TIMED_OUT' });
  });

  it('a live job’s operation is left alone, and a long queue of them does not hide an abandoned one', async () => {
    const live = Array.from({ length: FAILED_OPERATIONS_BATCH + 5 }, (_, n) => `live-${n}`);
    // The abandoned one is looked at last: behind a whole batch of live ones.
    await ops().insertMany([...live.map(operationDocument), operationDocument('gone')]);
    await t.db.collection(JOBS_COLLECTION).insertMany(
      live.map((id) => ({
        _id: id as never,
        kind: 'operation:not-run-here',
        state: 'queued',
        failures: [],
      })),
    );
    await sweep();
    await swept();
    await sweep();
    await swept();
    expect(await stateOf('gone')).toBe('failed');
    expect(await ops().countDocuments({ state: 'queued' })).toBe(live.length);
  });

  it('new operations never keep one that waits for another look out of the batch', async () => {
    const hold = gate();
    kind.script = () => hold.opened;
    try {
      // Only the run asked for below may look: no further periodic ones, and the one of the startup is over (the kind
      // runs one at a time, so this run ends after it).
      (app.get(QueueWorker) as unknown as { timers: Set<NodeJS.Timeout> }).timers.forEach(clearInterval);
      await sweep();
      await swept();
      // Abandoned (no job), looked at a minute ago; then a whole batch of new operations arrives.
      await ops().insertOne({ ...operationDocument('waiting'), checkedAt: new Date(Date.now() - 60_000) });
      for (let n = 0; n < FAILED_OPERATIONS_BATCH; n++) await startInTransaction('model-processing', `new-${n}`);
      await sweep();
      await swept();
      expect(await stateOf('waiting')).toBe('failed');
    } finally {
      hold.open();
      await expect
        .poll(() => ops().countDocuments({ state: { $in: ['queued', 'running'] } }), { timeout: ciMs(60_000) })
        .toBe(0);
    }
  }, 120_000);

  it('the check reads the unfinished operations from the index, without sorting in memory', async () => {
    const plan = JSON.stringify((await unfinishedOperations(ops()).explain('queryPlanner')).queryPlanner.winningPlan);
    expect(plan).toContain('state_1_checkedAt_1');
    expect(plan).not.toMatch(/"stage":"(SORT|COLLSCAN)"/);
  });
});
