import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { buffer } from 'node:stream/consumers';
import type { Request } from 'express';
import { MongoNetworkError } from 'mongodb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { err, ok } from '@mish/service-kit';
import {
  receiveSingleFile,
  storageFailure,
  type FilePart,
  type SingleFileLimits,
} from '../../src/shared/receive-single-file';
import { over, PART_END, partHead } from './lost-connection';

const MULTIPART = 'multipart/form-data; boundary=lostboundary';
const LIMITS: SingleFileLimits = { maxBytes: 1000, maxDurationS: 30 };
const whole = (content: string | Buffer, head = partHead('a.bin')) =>
  Buffer.concat([head, Buffer.from(content), PART_END]);
const discard = () => Promise.resolve();
const taken = async (part: FilePart) => ok({ value: await buffer(part.stream), discard });
const refusal = (pointer: string, code: string) => ({
  ok: false,
  error: { code: 'REQUEST_INVALID', errors: [{ pointer, code }] },
});

const servers: http.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
});

/** The head of the file part and its first bytes: busboy names the part only once something follows its head. */
const started = Buffer.concat([partHead('a.bin'), Buffer.from('some of the file')]);

/** A request that declares `length` bytes and has sent `body`; `request` is its server side. */
async function send(body: Buffer, length = body.length, contentType = MULTIPART) {
  let arrived!: (request: IncomingMessage) => void;
  const request = new Promise<IncomingMessage>((resolve) => (arrived = resolve));
  const server = http.createServer((incoming) => arrived(incoming));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const headers = { 'Content-Type': contentType, 'Content-Length': length };
  const client = http.request({ host: '127.0.0.1', port, method: 'POST', headers });
  client.on('error', () => undefined);
  client.write(body);
  return { request: (await request) as Request, client };
}

describe('receiveSingleFile', () => {
  it('hands over the stream, the name in UTF-8 and the accepted fields sent before the file', async () => {
    const head = partHead('p\u0159\u00ed\u010dn\u00fd.bin', { mode: 'a', other: 'b', long: 'x'.repeat(129) });
    const { request } = await send(whole('abc', head));
    const limits = { ...LIMITS, fieldNames: new Set(['mode', 'long', 'late']) };
    const seen: unknown[] = [];
    const result = await receiveSingleFile(request, limits, (part) => {
      seen.push(part.fileName, { ...part.fields });
      return taken(part);
    });
    expect(seen).toEqual(['p\u0159\u00ed\u010dn\u00fd.bin', { mode: 'a' }]);
    expect(result.ok && String(result.value.value)).toBe('abc');
    expect(result.ok && result.value.lost()).toBe(false);
  });

  it.each([
    [1000, 1000],
    [1001, 1001],
    [500_000, 1001],
  ])(
    'a file of %i bytes, limit 1000: %i are read; a value taken from a larger one is discarded',
    async (size, read) => {
      const { request } = await send(whole(Buffer.alloc(size, 1)));
      const discarded = vi.fn(discard);
      let length = 0;
      const result = await receiveSingleFile(request, LIMITS, async (part) => {
        length = (await buffer(part.stream)).length;
        return ok({ value: length, discard: discarded });
      });
      expect(length).toBe(read);
      const refused = { ok: false, error: { code: 'FILE_TOO_LARGE', params: { fileName: 'a.bin', maxMegabytes: 0 } } };
      expect(result).toMatchObject(size > 1000 ? refused : { ok: true });
      expect(discarded).toHaveBeenCalledTimes(size > 1000 ? 1 : 0);
    },
  );

  it('the deadline ends with the answer: a connection still sending is not closed later', async () => {
    // The part is complete, the rest of the declared body is still to come.
    const { request } = await send(whole('abc').subarray(0, -4), 4000);
    const result = await receiveSingleFile(request, { ...LIMITS, maxDurationS: 0.5 }, taken);
    expect(result.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(request.destroyed).toBe(false);
  });

  it('a field sent after the file or never sent is absent, whatever its name', async () => {
    const late = '\r\n--lostboundary\r\nContent-Disposition: form-data; name="late"\r\n\r\nv';
    const { request } = await send(whole(`abc${late}`));
    let fields!: FilePart['fields'];
    await receiveSingleFile(request, { ...LIMITS, fieldNames: new Set(['late', 'constructor']) }, (part) => {
      fields = part.fields;
      return taken(part);
    });
    await over(request);
    expect([fields['late'], fields['constructor']]).toEqual([undefined, undefined]);
  });

  it('what naming the missing thing throws is thrown', async () => {
    const { request } = await send(PART_END);
    const withoutFile = () => {
      throw new Error('broken');
    };
    await expect(receiveSingleFile(request, LIMITS, taken, withoutFile)).rejects.toThrow('broken');
  });

  it.each([
    ['text/plain', 'MULTIPART_REQUIRED'],
    ['multipart/form-data', 'MULTIPART_INVALID'],
  ])('%s is refused (%s) and no file is taken', async (contentType, code) => {
    const { request } = await send(Buffer.from('abc'), 3, contentType);
    const onFile = vi.fn(taken);
    expect(await receiveSingleFile(request, LIMITS, onFile)).toMatchObject(refusal('', code));
    expect(onFile).not.toHaveBeenCalled();
  });

  it('a body without the file asks the caller what is missing', async () => {
    const { request } = await send(PART_END);
    const result = await receiveSingleFile(request, LIMITS, taken, () => ({ code: 'NOT_FOUND' }));
    expect(result).toEqual(err({ code: 'NOT_FOUND' }));
  });

  it.each([
    ['at once', () => err({ code: 'NOT_FOUND' } as const)],
    ['later', () => Promise.resolve(err({ code: 'NOT_FOUND' } as const))],
  ])('a refusal %s without reading is answered, and the request is no longer read', async (_, onFile) => {
    const { request } = await send(whole(Buffer.alloc(500_000, 1)));
    const result = await receiveSingleFile(request, { ...LIMITS, maxBytes: 1_000_000 }, onFile);
    expect(result).toEqual(err({ code: 'NOT_FOUND' }));
    expect(request.readableFlowing).toBe(false);
  });

  it('a value taken without reading the stream: the rest of the body is read all the same', async () => {
    const { request } = await send(whole(Buffer.alloc(500_000, 1)));
    await receiveSingleFile(request, { ...LIMITS, maxBytes: 1_000_000 }, () => ok({ value: 1, discard }));
    await over(request);
    expect(request.readableEnded).toBe(true);
  });

  it.each([
    [
      'throws',
      () => {
        throw new Error('broken');
      },
    ],
    ['rejects', () => Promise.reject(new Error('broken'))],
  ])('what onFile %s is thrown, and the body is still read to its end', async (_, onFile) => {
    const { request } = await send(whole(Buffer.alloc(500_000, 1)));
    await expect(receiveSingleFile(request, { ...LIMITS, maxBytes: 1_000_000 }, onFile)).rejects.toThrow('broken');
    await over(request);
    expect(request.readableEnded).toBe(true);
  });

  it('a slow client is cut at the deadline: the stream fails, the connection is left for the answer', async () => {
    const { request } = await send(started, 4000);
    let read: Promise<unknown> | undefined;
    const result = await receiveSingleFile(request, { ...LIMITS, maxDurationS: 0.1 }, (part) => {
      read = buffer(part.stream).catch((e: Error) => e.message);
      return new Promise<never>(() => undefined);
    });
    expect(result).toMatchObject(refusal('/file', 'UPLOAD_TOO_SLOW'));
    expect(await read).toBe('upload aborted: UPLOAD_TOO_SLOW');
    // The connection is left open for the answer.
    expect(request.destroyed).toBe(false);
  });

  it('a client that aborts mid-file: the stream fails', async () => {
    const { request, client } = await send(started, 4000);
    let read: Promise<unknown> | undefined;
    const result = await receiveSingleFile(request, LIMITS, async (part) => {
      read = buffer(part.stream).catch((e: Error) => e.message);
      client.destroy();
      await read;
      return err({ code: 'NOT_FOUND' });
    });
    expect(result).toMatchObject(refusal('/file', 'UPLOAD_INTERRUPTED'));
    expect(await read).toBe('upload aborted: UPLOAD_INTERRUPTED');
  });

  it('aborted while onFile still works: answered at once, what it takes later is discarded', async () => {
    const { request, client } = await send(started, 4000);
    let finish!: () => void;
    const work = new Promise<void>((resolve) => (finish = resolve));
    const discarded = vi.fn(() => Promise.reject(new Error('left behind')));
    let part!: FilePart;
    const result = await receiveSingleFile(request, LIMITS, async (p) => {
      part = p;
      client.destroy();
      await work;
      return ok({ value: 1, discard: discarded });
    });
    expect(result).toMatchObject(refusal('/file', 'UPLOAD_INTERRUPTED'));
    expect(part.answered()).toBe(true);
    finish();
    await vi.waitFor(() => expect(discarded).toHaveBeenCalledOnce());
  });

  it('a connection that closes after the file was taken is told by lost()', async () => {
    const { request, client } = await send(whole('abc').subarray(0, -4), 4000);
    const result = await receiveSingleFile(request, LIMITS, taken);
    expect(result.ok && result.value.lost()).toBe(false);
    client.destroy();
    await vi.waitFor(() => expect(result.ok && result.value.lost()).toBe(true));
  });

  it('storageFailure: too large, the database gone, anything else', () => {
    const lost = new MongoNetworkError('reset');
    expect(storageFailure(lost, true, 'a.bin', 3 * 1024 * 1024 + 1)).toEqual({
      code: 'FILE_TOO_LARGE',
      params: { fileName: 'a.bin', maxMegabytes: 3 },
    });
    expect(storageFailure(lost, false, 'a.bin', 1)).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(storageFailure(new Error('x'), false, 'a.bin', 1)).toMatchObject({
      code: 'REQUEST_INVALID',
      errors: [{ pointer: '/file', code: 'UPLOAD_INTERRUPTED' }],
    });
  });
});
