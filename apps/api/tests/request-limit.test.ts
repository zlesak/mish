// #960: how long a request may take. The app as main.ts builds it, on a server created with low limits: the one of
// every request (Node's `requestTimeout`) and the uploads' own. Bodies are written by hand over one socket.
import 'reflect-metadata';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { captureLogger, ciMs, createTestIssuer, TEST_ISSUER, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { createApp } from '../src/create-app';
import { runMigrations } from '../src/migrations/run-migrations';
// eslint-disable-next-line boundaries/dependencies -- the test lowers the upload's own limit below the option's minimum
import { IMPORT_OPTIONS } from '../src/modules/chapters/import/options';
// eslint-disable-next-line boundaries/dependencies -- the test lowers the upload's own limit below the option's minimum
import { MODELS_OPTIONS } from '../src/modules/models/options';
import { SERVER_REQUEST_TIMEOUT_MS } from '../src/shared/request-limit';
import { PART_END, partHead } from './shared/lost-connection';

/** The limit of every request and of its headers, ms. */
const GENERAL_MS = 700;
const HEADERS_MS = 500;
/** The uploads' own limit, seconds (below the options' minimum, only to keep the test short). */
const UPLOAD_S = 2.5;
const BLOCK = Buffer.alloc(16 * 1024, 7);

let t: TestDatabase;
let issuer: TestIssuer;
let app: NestExpressApplication;
let port: number;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: t.url });
  issuer = await createTestIssuer();
  const createServer = http.createServer;
  const spy = vi
    .spyOn(http, 'createServer')
    .mockImplementation(((handler: http.RequestListener) =>
      createServer(
        { requestTimeout: GENERAL_MS, headersTimeout: HEADERS_MS, connectionsCheckingInterval: 50 },
        handler,
      )) as typeof http.createServer);
  // Nest's adapter imports `http` as a module namespace, which follows the spy only when told to.
  syncBuiltinESMExports();
  ({ app } = await createApp(
    { NODE_ENV: 'test', OIDC_ISSUER: TEST_ISSUER, OIDC_JWKS_URI: 'http://127.0.0.1:9/certs', MONGO_URL: t.url },
    { keys: issuer.keys, logger: captureLogger().logger },
  ));
  spy.mockRestore();
  syncBuiltinESMExports();
  app.get<{ MODEL_UPLOAD_MAX_DURATION_S: number }>(MODELS_OPTIONS).MODEL_UPLOAD_MAX_DURATION_S = UPLOAD_S;
  app.get<{ MOODLE_IMPORT_MAX_DURATION_S: number }>(IMPORT_OPTIONS).MOODLE_IMPORT_MAX_DURATION_S = UPLOAD_S;
  await app.listen(0, '127.0.0.1');
  port = (app.getHttpServer().address() as AddressInfo).port;
});
afterAll(async () => {
  await app.close();
  await t.close();
});

const sockets: net.Socket[] = [];
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.destroy();
});

interface Answer {
  status: number;
  body: string;
}

/** One connection: what was sent is up to the test, the answers are read one after another. */
function connect() {
  const socket = net.connect(port, '127.0.0.1');
  sockets.push(socket);
  let received = '';
  let closed = false;
  socket.on('data', (chunk) => (received += String(chunk)));
  socket.on('error', () => undefined);
  socket.on('close', () => (closed = true));
  /** The next answer, or nothing when the connection closed without one. */
  const answer = async (): Promise<Answer | undefined> => {
    let found: Answer | undefined;
    await vi.waitFor(
      () => {
        const head = /^HTTP\/1\.1 (\d{3})[\s\S]*?\r\n\r\n/.exec(received);
        if (head === null) return expect(closed).toBe(true);
        const length = Number(/content-length: (\d+)/i.exec(head[0])?.[1] ?? 0);
        const body = received.slice(head[0].length, head[0].length + length);
        expect(Buffer.byteLength(body) >= length).toBe(true);
        found = { status: Number(head[1]), body };
        received = received.slice(head[0].length + body.length);
      },
      { timeout: ciMs(8_000), interval: 20 },
    );
    return found;
  };
  return { socket, answer, isClosed: () => closed };
}

const head = (method: string, path: string, headers: Record<string, string | number> = {}) =>
  `${method} ${path} HTTP/1.1\r\nHost: mish\r\n${Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join('')}\r\n`;

/** Writes `block` every 100 ms until `times` or the connection ends. */
async function trickle(socket: net.Socket, block: Buffer | string, times: number) {
  for (let i = 0; i < times && !socket.destroyed && !socket.writableEnded; i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (socket.writable) socket.write(block);
  }
}

const UPLOADS = [
  // Accepted: the file is stored and its check started.
  { name: 'a model file', path: '/api/models/uploads', fields: {}, done: { status: 202, body: '"file-check"' } },
  // Read to its end: only then is the model named before the file looked up.
  {
    name: 'a Moodle import',
    path: '/api/chapters/imports/moodle',
    fields: { mainModelId: '665f1c2ab4a3e21f9c0d1e7a' },
    done: { status: 422, body: 'MODEL_NOT_FOUND' },
  },
] as const;

let keyN = 0;
/** Sends the head of an upload whose file is `blocks` blocks long, and the start of its body. */
async function startUpload(
  connection: ReturnType<typeof connect>,
  { path, fields }: (typeof UPLOADS)[number],
  blocks: number,
) {
  const start = partHead('slow.zip', fields);
  connection.socket.write(
    head('POST', path, {
      Authorization: `Bearer ${await issuer.token({ sub: 'alice', roles: ['teacher'] })}`,
      'Idempotency-Key': `request-limit-key-${++keyN}`,
      'Content-Type': 'multipart/form-data; boundary=lostboundary',
      'Content-Length': start.length + blocks * BLOCK.length + PART_END.length,
    }),
  );
  connection.socket.write(start);
}

/** A public route with a small JSON body, declared longer than what is sent in time. */
const slowOther = async (connection: ReturnType<typeof connect>) => {
  const started = performance.now();
  connection.socket.write(head('POST', '/api/rum', { 'Content-Type': 'application/json', 'Content-Length': 2000 }));
  void trickle(connection.socket, ' ', 40);
  const answer = await connection.answer();
  return { status: answer?.status, afterMs: performance.now() - started };
};

const chunks = async () => {
  let count = 0;
  for (const { name } of await t.db.listCollections().toArray())
    if (name.endsWith('.chunks')) count += await t.db.collection(name).countDocuments();
  return count;
};

describe.each(UPLOADS)('uploading $name', (upload) => {
  it('a file that keeps coming may take longer than other requests', async () => {
    const connection = connect();
    await startUpload(connection, upload, 14);
    await trickle(connection.socket, BLOCK, 14);
    connection.socket.write(PART_END);
    const answer = await connection.answer();
    expect(answer?.status, answer?.body).toBe(upload.done.status);
    expect(answer?.body).toContain(upload.done.body);
  });

  it('past its own limit: UPLOAD_TOO_SLOW while the client still sends, and nothing is kept', async () => {
    const before = await chunks();
    const connection = connect();
    const started = performance.now();
    await startUpload(connection, upload, 100);
    void trickle(connection.socket, BLOCK, 60);
    const answer = await connection.answer();
    expect(performance.now() - started).toBeGreaterThan(UPLOAD_S * 1000 - 200);
    expect(answer?.status).toBe(400);
    expect(answer?.body).toContain('UPLOAD_TOO_SLOW');
    await vi.waitFor(() => expect(connection.isClosed()).toBe(true));
    await expect.poll(chunks, { timeout: ciMs(5_000) }).toBe(before);
  });

  it('stalled: ended by its own limit, what was stored is removed', async () => {
    const before = await chunks();
    const connection = connect();
    await startUpload(connection, upload, 100);
    // More than one GridFS chunk, then nothing.
    for (let i = 0; i < 20; i++) connection.socket.write(BLOCK);
    await expect.poll(chunks, { timeout: ciMs(2_000) }).toBeGreaterThan(before);
    const answer = await connection.answer();
    expect(answer?.status).toBe(400);
    expect(answer?.body).toContain('UPLOAD_TOO_SLOW');
    await expect.poll(chunks, { timeout: ciMs(5_000) }).toBe(before);
  });
});

describe('every other request', () => {
  it('the server waits longer than any upload may, for the headers as long as before', () => {
    const server = app.getHttpServer() as http.Server;
    expect(server.requestTimeout).toBe(SERVER_REQUEST_TIMEOUT_MS);
    expect(SERVER_REQUEST_TIMEOUT_MS).toBeGreaterThan(5 * 3600_000);
    expect(server.headersTimeout).toBe(HEADERS_MS);
  });

  it('a slow body still ends at the general limit, with 408', async () => {
    const { status, afterMs } = await slowOther(connect());
    expect(status).toBe(408);
    expect(afterMs).toBeGreaterThan(GENERAL_MS - 100);
    expect(afterMs).toBeLessThan(ciMs(GENERAL_MS + 800));
  });

  it('slow headers still end at their limit', async () => {
    const connection = connect();
    connection.socket.write('GET /api/health HTTP/1.1\r\nHost: mish\r\n');
    void trickle(connection.socket, 'X-Slow: 1\r\n', 40);
    expect((await connection.answer())?.status).toBe(408);
  });

  it('a slow body refused before it is read ends at the general limit too', async () => {
    const connection = connect();
    const started = performance.now();
    connection.socket.write(
      head('POST', '/api/models/uploads', {
        'Content-Type': 'multipart/form-data; boundary=lostboundary',
        'Content-Length': 100_000,
      }),
    );
    void trickle(connection.socket, BLOCK.subarray(0, 10), 40);
    expect((await connection.answer())?.status).toBe(401);
    await vi.waitFor(() => expect(connection.isClosed()).toBe(true), { timeout: ciMs(3_000) });
    expect(performance.now() - started).toBeLessThan(ciMs(GENERAL_MS + 800));
  });

  it('several requests on one connection: each has its own limit, also after an upload', async () => {
    const connection = connect();
    connection.socket.write(head('GET', '/api/health'));
    expect((await connection.answer())?.status).toBe(200);
    // Past the first request's limit: its timer must not end the connection.
    await new Promise((resolve) => setTimeout(resolve, GENERAL_MS + 200));
    await startUpload(connection, UPLOADS[0], 10);
    await trickle(connection.socket, BLOCK, 10);
    connection.socket.write(PART_END);
    const accepted = await connection.answer();
    expect(accepted?.status, accepted?.body).toBe(202);
    const { status, afterMs } = await slowOther(connection);
    expect(status).toBe(408);
    expect(afterMs).toBeLessThan(ciMs(GENERAL_MS + 800));
  });

  it('a body that goes on after the answered file is ended too', async () => {
    const connection = connect();
    // Declares more than it ever sends.
    await startUpload(connection, UPLOADS[0], 100);
    await trickle(connection.socket, BLOCK, 10);
    connection.socket.write(PART_END);
    const accepted = await connection.answer();
    expect(accepted?.status, accepted?.body).toBe(202);
    await vi.waitFor(() => expect(connection.isClosed()).toBe(true), { timeout: ciMs(4_000) });
  });
});
