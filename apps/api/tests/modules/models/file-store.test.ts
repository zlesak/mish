import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { ciMs } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { Readable } from 'node:stream';
import { bucketCounts, holdChunkInsert, overLimitWhileHeld, UPLOAD_PART } from '../../shared/gridfs-hold.fixture';
import { storeStream } from '../../../src/modules/models/file-store';
import { FILES_BUCKET } from '../../../src/modules/models/model';

// #502: a failed GridFS upload leaves no chunk behind, even when a chunk insert is still in flight when it fails
// (pipeToUpload). The insert of the first chunk is held while the second part of the source goes over the limit.

let t: TestDatabase;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  await t?.close();
});

const META = { ownerId: 'u', fileName: 'f.bin' };

describe('storeStream: an upload that fails while a chunk insert is in flight (#502)', () => {
  it('rejects only after the insert settled, and leaves no file and no chunk', async () => {
    const { held, landed } = holdChunkInsert(FILES_BUCKET, { n: 0, release: () => sleep(ciMs(1_000)) });
    const stored = storeStream(t.db, overLimitWhileHeld(held), META, UPLOAD_PART + 1).then(
      () => null,
      (e: unknown) => e,
    );
    await held;
    expect(String(await stored)).toMatch(/file over the upload limit/);
    await landed;
    expect(await bucketCounts(t.db, FILES_BUCKET)).toEqual([0, 0]);
  });

  it('a failed insert in a write of several chunks leaves no chunk of the others', async () => {
    // One write of three chunks: the insert of chunk 1 fails while the one of chunk 2 would still be in flight.
    const { held, landed } = holdChunkInsert(FILES_BUCKET, {
      n: 2,
      failChunk: 1,
      release: () => sleep(ciMs(1_000)),
    });
    const source = Readable.from([Buffer.alloc(3 * 255 * 1024, 3)]);
    const stored = storeStream(t.db, source, META, 10 * UPLOAD_PART).then(
      () => null,
      (e: unknown) => e,
    );
    expect(String(await stored)).toMatch(/chunk insert failed/);
    await Promise.race([held.then(() => landed), sleep(ciMs(1_000))]);
    expect(await bucketCounts(t.db, FILES_BUCKET)).toEqual([0, 0]);
  });
});
