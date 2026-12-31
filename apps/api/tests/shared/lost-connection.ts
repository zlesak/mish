// #696: uploads whose connection closes before the server has read the body, held on the server's side of the request,
// never by timing. Restore the spies with `vi.restoreAllMocks()`.
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { finished } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import { expect, onTestFinished, vi } from 'vitest';
import { Collection } from 'mongodb';
import { ciMs } from '@mish/service-kit/testing';

const BOUNDARY = 'lostboundary';

/** The head of the one `file` part, after the text `fields`. */
export const partHead = (fileName: string, fields: Record<string, string> = {}): Buffer =>
  Buffer.from(
    Object.entries(fields)
      .map(([name, value]) => `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)
      .join('') +
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
  );

export const PART_END = Buffer.from(`\r\n--${BOUNDARY}--\r\n`);

/** A multipart POST that declares a body of `length` bytes; the test writes it. */
export function openMultipart(
  app: INestApplication,
  path: string,
  headers: Record<string, string>,
  length: number,
): http.ClientRequest {
  const request = http.request({
    host: '127.0.0.1',
    port: (app.getHttpServer().address() as AddressInfo).port,
    method: 'POST',
    path,
    headers: {
      ...headers,
      'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`,
      'Content-Length': String(length),
    },
  });
  request.on('error', () => undefined);
  // The socket goes away with the test, also when an assertion fails first.
  onTestFinished(() => void request.destroy());
  return request;
}

/** Resolves once `request` is over: read to its end, or its connection closed. */
export const over = (request: IncomingMessage): Promise<void> =>
  new Promise((resolve) => void finished(request, () => resolve()));

/** The server stops reading `request` for good, as it does for a while when storage is slower than the client. */
export function stopReading(request: IncomingMessage): void {
  vi.spyOn(request, 'resume').mockReturnThis();
  request.pause();
}

/**
 * Watches the service method that reads an upload (its first argument is the request): `request()` is the last one,
 * `ended()` counts the calls that answered. `before` runs before the method starts to read, `started` right after,
 * before any byte reaches it.
 */
export function watchUpload<M extends string>(
  service: Record<M, (request: never, ...rest: never[]) => Promise<unknown>>,
  method: M,
  hooks: { before?: (r: IncomingMessage) => Promise<unknown>; started?: (r: IncomingMessage) => void } = {},
) {
  const real = service[method].bind(service) as (...args: unknown[]) => Promise<unknown>;
  let last: IncomingMessage | undefined;
  let ended = 0;
  vi.spyOn(service as Record<string, (...args: unknown[]) => Promise<unknown>>, method).mockImplementation(
    async (...args: unknown[]) => {
      const request = args[0] as IncomingMessage;
      last = request;
      await hooks.before?.(request);
      const answer = real(...args);
      hooks.started?.(request);
      const result = await answer;
      ended++;
      return result;
    },
  );
  return { request: () => last, ended: () => ended };
}

/**
 * The whole body arrives while the server does not read it, then the connection closes; `watched` needs
 * `started: stopReading`. The handler must answer all the same.
 */
export async function loseUnreadBody(
  client: http.ClientRequest,
  watched: ReturnType<typeof watchUpload>,
  body: Buffer,
): Promise<void> {
  client.end(body);
  await expect.poll(() => watched.request()?.complete, { timeout: ciMs(5_000) }).toBe(true);
  expect(watched.request()!.readableEnded).toBe(false);
  client.destroy();
  await expect.poll(watched.ended, { timeout: ciMs(5_000) }).toBe(1);
}

/** The connection closes before the handler starts to read (its guards run first); `watched` needs `before: over`. */
export async function loseBeforeRead(
  client: http.ClientRequest,
  watched: ReturnType<typeof watchUpload>,
  start: Buffer,
): Promise<void> {
  client.write(start);
  await expect.poll(watched.request, { timeout: ciMs(5_000) }).toBeDefined();
  client.destroy();
  await expect.poll(watched.ended, { timeout: ciMs(5_000) }).toBe(1);
}

/**
 * A complete request (its Content-Length is exact) whose multipart body ends early, without the closing boundary:
 * the answer, and every error nothing listened to while the request was handled.
 */
export async function sendEndingEarly(
  app: INestApplication,
  path: string,
  headers: Record<string, string>,
  body: Buffer,
): Promise<{ status: number | undefined; body: unknown; uncaught: unknown[] }> {
  const uncaught: unknown[] = [];
  const note = (error: unknown) => uncaught.push(error);
  process.on('uncaughtException', note);
  onTestFinished(() => void process.off('uncaughtException', note));
  const server = app.getHttpServer() as http.Server;
  let handled: Promise<void> | undefined;
  server.once('request', (incoming: IncomingMessage) => {
    handled = over(incoming);
  });
  const client = openMultipart(app, path, headers, body.length);
  const answer = new Promise<{ status: number | undefined; body: unknown }>((resolve, reject) => {
    client.on('error', reject);
    client.on('response', (response) => {
      const parts: Buffer[] = [];
      response.on('data', (chunk: Buffer) => parts.push(chunk));
      response.on('end', () =>
        resolve({ status: response.statusCode, body: JSON.parse(String(Buffer.concat(parts))) }),
      );
    });
  });
  client.end(body);
  const result = await answer;
  await handled;
  // An 'error' event is emitted on a later tick than the one that destroys its stream.
  await new Promise((resolve) => setImmediate(resolve));
  return { ...result, uncaught };
}

/** Holds the first `method` write of `collection` until `release`; `held` resolves once it waits. */
export function holdWrite(
  collection: string,
  method: 'insertOne' | 'updateOne' = 'insertOne',
): { held: Promise<void>; release: () => void } {
  const write = Collection.prototype[method] as (this: Collection, ...args: unknown[]) => Promise<unknown>;
  let onHold!: () => void;
  const held = new Promise<void>((resolve) => (onHold = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  vi.spyOn(Collection.prototype, method).mockImplementation(async function (this: Collection, ...args: unknown[]) {
    if (first && this.collectionName === collection) {
      first = false;
      onHold();
      await released;
    }
    return write.apply(this, args) as never;
  });
  return { held, release };
}

/** Holds the first call of `method` of a service until `release`; `held` resolves once it waits. */
export function holdCall<M extends string>(
  service: Record<M, (...args: never[]) => Promise<unknown>>,
  method: M,
): { held: Promise<void>; release: () => void } {
  const target = service as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = target[method]!.bind(service);
  let onHold!: () => void;
  const held = new Promise<void>((resolve) => (onHold = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(target, method).mockImplementationOnce(async (...args: unknown[]) => {
    onHold();
    await released;
    return real(...args);
  });
  return { held, release };
}
