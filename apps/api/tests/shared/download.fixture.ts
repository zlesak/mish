// Downloads that do not run to their end, on the server's own GridFS stream replaced by one the test feeds. Restore the
// spy with `vi.restoreAllMocks()`.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Readable } from 'node:stream';
import type { INestApplication } from '@nestjs/common';
import { GridFSBucket } from 'mongodb';
import { expect, onTestFinished, vi } from 'vitest';
import { ciMs } from '@mish/service-kit/testing';

/** The next download stream of any bucket gives one byte and then waits. */
export function stalledDownload(): Readable {
  const source = new Readable({ read: () => undefined });
  source.push(Buffer.from('x'));
  vi.spyOn(GridFSBucket.prototype, 'openDownloadStream').mockReturnValueOnce(source as never);
  return source;
}

/** GET `path`, gone once the first bytes of the answer are here; the server closes `source` too. */
export async function leaveDownload(
  app: INestApplication,
  path: string,
  headers: Record<string, string>,
  source: Readable,
): Promise<void> {
  const { port } = app.getHttpServer().address() as AddressInfo;
  const client = http.get({ host: '127.0.0.1', port, path, headers });
  client.on('error', () => undefined);
  onTestFinished(() => void client.destroy());
  await new Promise<void>((resolve) => client.on('response', (response) => response.once('data', () => resolve())));
  client.destroy();
  await expect.poll(() => source.destroyed, { timeout: ciMs(5_000) }).toBe(true);
}
