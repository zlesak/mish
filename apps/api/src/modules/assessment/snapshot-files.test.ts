import 'reflect-metadata';
import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { ATTEMPTS_COLLECTION, RESULTS_COLLECTION } from './attempt';
import { AttemptSnapshotFilesImpl } from './snapshot-files';

// The `models` port AttemptSnapshotFiles = matrix condition attempt-snapshot (FILE-028, ADR 0007 R64, S8): only the
// caller's OWN attempt or result, only a snapshot of THIS model, only a file the snapshot names.

const model = (modelId: string, fileId: string, textureFileId: string) => ({
  modelId,
  textureId: 'tex',
  fileId,
  version: 1,
  textures: [{ textureId: 'tex', textureFileId, isPrimary: false }],
});

let t: TestDatabase;
let impl: AttemptSnapshotFilesImpl;
beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  impl = new AttemptSnapshotFilesImpl({ db: () => t.db } as unknown as MongoClient);
  await t.db.collection(ATTEMPTS_COLLECTION).insertOne({
    _id: 'at-1',
    userId: 'bart',
    state: 'in-progress',
    snapshot: {
      questions: [
        { questionId: 'q1', type: 'SINGLE_CHOICE' },
        { questionId: 'q2', type: 'TEXTURE_CLICK', model: model('m-1', 'glb-old', 'tex-old') },
      ],
    },
  } as never);
  await t.db.collection(RESULTS_COLLECTION).insertOne({
    _id: 'r-1',
    userId: 'dora',
    items: [{ questionId: 'q2', question: { type: 'TEXTURE_CLICK', model: model('m-1', 'glb-r', 'tex-r') } }],
  } as never);
});
afterAll(async () => {
  await t.close();
});

describe('AttemptSnapshotFilesImpl (FILE-028)', () => {
  it('FILE-028: a running attempt names the viewer file and the texture files of its model snapshot', async () => {
    expect(await impl.hasSnapshotFile('bart', 'm-1', 'glb-old')).toBe(true);
    expect(await impl.hasSnapshotFile('bart', 'm-1', 'tex-old')).toBe(true);
  });

  it('FILE-028: a result (closed attempt) names its snapshot files too', async () => {
    expect(await impl.hasSnapshotFile('dora', 'm-1', 'glb-r')).toBe(true);
    expect(await impl.hasSnapshotFile('dora', 'm-1', 'tex-r')).toBe(true);
  });

  it('FILE-028 (IDOR): never another user’s snapshot, another model, or a file the snapshot does not name', async () => {
    expect(await impl.hasSnapshotFile('erik', 'm-1', 'glb-old')).toBe(false);
    expect(await impl.hasSnapshotFile('bart', 'm-1', 'glb-r')).toBe(false);
    expect(await impl.hasSnapshotFile('bart', 'm-2', 'glb-old')).toBe(false);
    expect(await impl.hasSnapshotFile('bart', 'm-1', 'other')).toBe(false);
  });
});
