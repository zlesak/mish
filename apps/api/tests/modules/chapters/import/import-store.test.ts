import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { ciMs } from '@mish/service-kit/testing';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { bucketCounts, holdChunkInsert, overLimitWhileHeld, UPLOAD_PART } from '../../../shared/gridfs-hold.fixture';
import { IMPORT_FILES_BUCKET, storeArchive } from '../../../../src/modules/chapters/import/import-store';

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

describe('storeArchive: an upload that fails while a chunk insert is in flight (#502)', () => {
  it('rejects only after the insert settled, and leaves no file and no chunk', async () => {
    const { held, landed } = holdChunkInsert(IMPORT_FILES_BUCKET, { n: 0, release: () => sleep(ciMs(1_000)) });
    const stored = storeArchive(t.db, overLimitWhileHeld(held), META, UPLOAD_PART + 1).then(
      () => null,
      (e: unknown) => e,
    );
    await held;
    expect(String(await stored)).toMatch(/archive over the upload limit/);
    await landed;
    expect(await bucketCounts(t.db, IMPORT_FILES_BUCKET)).toEqual([0, 0]);
  });
});
