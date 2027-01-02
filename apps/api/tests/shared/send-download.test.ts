import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import { GridFSBucket, type Db, type GridFSBucketReadStream } from 'mongodb';
import { afterAll, beforeAll, describe, expect, inject, it, onTestFinished, vi } from 'vitest';
import { ciMs } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { sendDownload } from '../../src/shared/send-download';

/** A server that answers with `send`, and the client's side of one GET. */
async function get(send: (response: http.ServerResponse) => void, method = 'GET') {
  const server = http.createServer((_, response) => send(response));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const client = http.request({ host: '127.0.0.1', port, method });
  client.end();
  client.on('error', () => undefined);
  onTestFinished(() => {
    client.destroy();
    server.closeAllConnections();
    server.close();
  });
  return client;
}

const firstBytes = (client: http.ClientRequest) =>
  new Promise<http.IncomingMessage>((resolve) =>
    client.on('response', (response) => response.once('data', () => resolve(response))),
  );

describe('sendDownload', () => {
  let t: TestDatabase;
  let db: Db;
  beforeAll(async () => {
    t = await testDatabase(inject('mongoUrl'));
    db = t.db;
  });
  afterAll(async () => {
    await t.close();
  });

  it('a client gone in the middle closes the GridFS stream and its cursor', { timeout: ciMs(30_000) }, async () => {
    const bucket = new GridFSBucket(db, { bucketName: 'sent' });
    const upload = bucket.openUploadStream('big');
    await new Promise<void>((resolve) => upload.end(Buffer.alloc(48 * 1024 * 1024, 1), () => resolve()));
    let source!: GridFSBucketReadStream;
    const client = await get((response) => {
      source = bucket.openDownloadStream(upload.id);
      sendDownload(source, response);
    });
    const response = await firstBytes(client);
    response.pause();
    client.destroy();
    // More than one batch of chunks: the database holds a cursor open for the rest.
    const cursor = () =>
      (source as unknown as { s: { cursor?: { id?: { isZero(): boolean }; killed: boolean } } }).s.cursor;
    expect(cursor()!.id!.isZero()).toBe(false);
    await expect.poll(() => source.destroyed, { timeout: ciMs(5_000) }).toBe(true);
    await expect.poll(() => cursor()!.killed, { timeout: ciMs(5_000) }).toBe(true);
  });

  it('HEAD sends headers only: the file is not read', async () => {
    const bucket = new GridFSBucket(db, { bucketName: 'head' });
    const upload = bucket.openUploadStream('big');
    await new Promise<void>((resolve) => upload.end(Buffer.alloc(1024 * 1024, 1), () => resolve()));
    const source = bucket.openDownloadStream(upload.id);
    const read = vi.spyOn(source, '_read');
    const client = await get((response) => {
      response.setHeader('Content-Length', String(1024 * 1024));
      sendDownload(source, response);
    }, 'HEAD');
    const answer = await new Promise<http.IncomingMessage>((resolve) => client.on('response', resolve));
    answer.resume();
    await new Promise((resolve) => answer.on('end', resolve));
    expect(answer.headers['content-length']).toBe(String(1024 * 1024));
    await vi.waitFor(() => expect(source.destroyed).toBe(true));
    expect(read).not.toHaveBeenCalled();
  });

  it('a source that fails in the middle cuts the answer: nothing is appended', async () => {
    const source = new Readable({ read: () => undefined });
    source.push(Buffer.from('half'));
    const client = await get((response) => {
      response.setHeader('Content-Length', '100');
      sendDownload(source, response);
    });
    const parts: Buffer[] = [];
    const answer = await new Promise<http.IncomingMessage>((resolve) => client.on('response', resolve));
    answer.on('data', (chunk: Buffer) => parts.push(chunk));
    answer.on('error', () => undefined);
    await vi.waitFor(() => expect(String(Buffer.concat(parts))).toBe('half'));
    source.destroy(new Error('read failed'));
    await new Promise((resolve) => answer.on('close', resolve));
    expect(answer.complete).toBe(false);
    expect(String(Buffer.concat(parts))).toBe('half');
  });

  it('a client gone before the answer starts: the source is closed, nothing is thrown', async () => {
    const source = new Readable({ read: () => undefined });
    let sent = false;
    const client = await get((response) => {
      response.on('close', () => {
        sendDownload(source, response);
        sent = true;
      });
      client.destroy();
    });
    await vi.waitFor(() => expect(sent).toBe(true));
    await vi.waitFor(() => expect(source.destroyed).toBe(true));
  });
});
