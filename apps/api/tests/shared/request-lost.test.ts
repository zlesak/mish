import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import { onRequestLost } from '../../src/shared/request-lost';
import { over } from './lost-connection';

/** One request with a body of `length` bytes of which `sent` are sent; `handle` runs on the server. */
async function served(
  length: number,
  sent: number,
  handle: (request: http.IncomingMessage, client: http.ClientRequest) => Promise<void>,
): Promise<void> {
  let arrived!: (request: http.IncomingMessage) => void;
  const request = new Promise<http.IncomingMessage>((resolve) => (arrived = resolve));
  const server = http.createServer((incoming) => arrived(incoming));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const client = http.request({ host: '127.0.0.1', port, method: 'POST', headers: { 'Content-Length': length } });
  client.on('error', () => undefined);
  client.write(Buffer.alloc(sent, 1));
  try {
    await handle(await request, client);
  } finally {
    client.destroy();
    server.closeAllConnections();
    server.close();
  }
}

describe('onRequestLost (#696)', () => {
  it('a body cut in the middle, and the call made only after the connection closed', async () => {
    await served(100, 10, async (request, client) => {
      const early = vi.fn();
      onRequestLost(request, early);
      client.destroy();
      await over(request);
      const late = vi.fn();
      onRequestLost(request, late);
      await vi.waitFor(() => expect(late).toHaveBeenCalledOnce());
      expect(early).toHaveBeenCalledOnce();
    });
  });

  it('a body that arrived whole and was not read: complete, and lost all the same', async () => {
    await served(100, 100, async (request, client) => {
      const lost = vi.fn();
      onRequestLost(request, lost);
      await vi.waitFor(() => expect(request.complete).toBe(true));
      client.destroy();
      await vi.waitFor(() => expect(lost).toHaveBeenCalledOnce());
    });
  });

  it('a body read to its end is not lost, also after the connection closes', async () => {
    await served(100, 100, async (request, client) => {
      const lost = vi.fn();
      onRequestLost(request, lost);
      request.resume();
      await over(request);
      client.destroy();
      await new Promise((resolve) => request.socket.once('close', resolve));
      expect(lost).not.toHaveBeenCalled();
    });
  });
});
