import 'reflect-metadata';
import { Readable } from 'node:stream';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ObjectId, type MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import {
  loadMatrix,
  KIT_MONGO,
  OUTBOX_COLLECTION,
  ServiceKitModule,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../../src/configure-app';
import { runMigrations } from '../../../src/migrations/run-migrations';
import { AssessmentModule } from '../../../src/modules/assessment';
import { ChaptersModule, ChapterTextSearch, ModelChapterAreaLinksModule } from '../../../src/modules/chapters';
import { FlagsModule } from '../../../src/modules/flags';
import { QuizzesModule } from '../../../src/modules/quizzes';
import {
  PREVIOUS_TREE_GRACE_MS,
  PreviousTreesCleanup,
  type PreviousTreesJob,
} from '../../../src/modules/models/cleanup';
import { MODELS_COLLECTION, UPLOADS_COLLECTION, type ModelDocument } from '../../../src/modules/models/model';
import { AttemptSnapshotFiles, ModelsModule } from '../../../src/modules/models/index';
import { MODELS_OPTIONS, modelsOptionsSchema, VIRUS_SCANNER } from '../../../src/modules/models/options';

// V11-9 end to end with the REAL modules (models, quizzes, chapters, assessment) and the outbox relay: the bug from
// planning – replacing the files of a model while a student's attempt uses it took the scene away (old tree released,
// download only of the current tree) – is gone (MOD-020, FILE-028); the impact preview reads the real quiz and chapter
// (MOD-019); the ports are wired one-way through their global modules.

vi.setConfig({ testTimeout: 60_000 });

@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
  exports: [ChapterTextSearch],
})
class NoTextSearchModule {}

const cleanScanner: VirusScanner = {
  async scan(content: Readable | Buffer): Promise<ScanVerdict> {
    if (!Buffer.isBuffer(content)) for await (const _ of content);
    return { verdict: 'clean' };
  },
};

let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await runMigrations({ url: withDatabase(inject('mongoUrl'), t.db.databaseName) });
  issuer = await createTestIssuer();
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, OUTBOX_POLL_MS: '20', QUEUE_POLL_MS: '20' }),
        matrix: loadMatrix(),
        logger: captureLogger().logger,
        keys: issuer.keys,
      }),
      NoTextSearchModule,
      FlagsModule.forRoot(defaultFlagValues()),
      ModelsModule,
      ChaptersModule,
      ModelChapterAreaLinksModule,
      QuizzesModule,
      AssessmentModule,
    ],
  })
    .overrideProvider(MODELS_OPTIONS)
    .useValue(modelsOptionsSchema.parse({}))
    .overrideProvider(VIRUS_SCANNER)
    .useValue(cleanScanner)
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app.close();
  await t.close();
});

const http = () => request(app.getHttpServer());
const auth = async (sub: string, roles: string[]) => ({
  Authorization: `Bearer ${await issuer.token({ sub, roles })}`,
});
let n = 0;
const key = () => `v119-key-${++n}-abcdef`;
const settled = (check: () => Promise<void>) => vi.waitFor(check, { timeout: ciMs(15_000), interval: 50 });
const modelDoc = async (id: string) =>
  (await t.db.collection<ModelDocument>(MODELS_COLLECTION).findOne({ _id: new ObjectId(id) }))!;
/** The detail texture's stable id and the id of its area of `color` (ADR 0009 R88: not the file's id). */
const detailArea = async (modelId: string, color = '#aabbcc') => {
  const detail = (await modelDoc(modelId)).otherTextures[0]!;
  return { textureId: detail.id, areaId: detail.areas.find((a) => a.color === color)!.areaId };
};

function glb(size: number): Buffer {
  const b = Buffer.alloc(size);
  b.write('glTF', 0, 'latin1');
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(size, 8);
  return b;
}
const jpeg = (fill: number) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
    Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0]),
    Buffer.alloc(40, fill),
    Buffer.from([0xff, 0xd9]),
  ]);

async function upload(fileName: string, content: Buffer): Promise<string> {
  const res = await http()
    .post('/api/models/uploads')
    .set(await auth('alice', ['teacher']))
    .set('Idempotency-Key', key())
    .attach('file', content, fileName);
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  let uploadId = '';
  await settled(async () => {
    const op = await http()
      .get(`/api/operations/${res.body.id}`)
      .set(await auth('alice', ['teacher']));
    expect(op.body.state).toBe('succeeded');
    uploadId = op.body.result.uploadId;
  });
  return uploadId;
}

async function tree(seed: number, csv: string) {
  const [m, main, detail, areas] = [
    await upload('organ.glb', glb(64 + seed)),
    await upload('main.jpg', jpeg(seed)),
    await upload('detail.jpg', jpeg(seed + 1)),
    await upload('detail.csv', Buffer.from(csv)),
  ];
  return {
    detail,
    files: {
      uploadId: m,
      fileSenseType: 'MODEL',
      relatedFiles: [
        { uploadId: main, fileSenseType: 'MAIN_TEXTURE' },
        {
          uploadId: detail,
          fileSenseType: 'OTHER_TEXTURE',
          relatedFiles: [{ uploadId: areas, fileSenseType: 'CSV_FILE' }],
        },
      ],
    },
  };
}

async function waitOperation(id: string) {
  await settled(async () => {
    const op = await http()
      .get(`/api/operations/${id}`)
      .set(await auth('alice', ['teacher']));
    expect(op.body.state).toBe('succeeded');
  });
}

const download = async (modelId: string, fileId: string, sub: string, roles: string[]) =>
  (
    await http()
      .get(`/api/models/${modelId}/files/${fileId}`)
      .set(await auth(sub, roles))
  ).status;

describe('V11-9: a model replaced during a running attempt (MOD-019, MOD-020, MOD-021, FILE-028)', () => {
  it('bart keeps the scene of his attempt and result, erik never gets the old files, deleting the model deletes them', async () => {
    // A published model with texture areas, a published quiz asking about one of them, a chapter linking it.
    const first = await tree(1, '#aabbcc;Lalok\n#00ff00;Krk\n');
    const created = await http()
      .post('/api/models')
      .set(await auth('alice', ['teacher']))
      .set('Idempotency-Key', key())
      .send({ name: 'Mozek', files: first.files });
    expect(created.status, JSON.stringify(created.body)).toBe(202);
    await waitOperation(created.body.id);
    const modelId = created.body.resource.id as string;
    expect(
      (
        await http()
          .post(`/api/models/${modelId}/publish`)
          .set(await auth('alice', ['teacher']))
          .send({ version: 1 })
      ).status,
    ).toBe(200);
    const lalok = await detailArea(modelId);
    const quiz = await http()
      .post('/api/quizzes')
      .set(await auth('alice', ['teacher']))
      .send({
        name: 'Lebka',
        description: 'Popis',
        chapterId: null,
        timeLimit: 0,
        maxAttempts: null,
        showCorrectAnswers: false,
        questions: [
          {
            type: 'TEXTURE_CLICK',
            questionText: 'Klikněte na lalok',
            points: 1,
            modelId,
            textureId: lalok.textureId,
            key: { type: 'TEXTURE_CLICK', areaId: lalok.areaId },
          },
        ],
      });
    expect(quiz.status, JSON.stringify(quiz.body)).toBe(201);
    const quizId = quiz.body.id as string;
    expect(
      (
        await http()
          .post(`/api/quizzes/${quizId}/publish`)
          .set(await auth('alice', ['teacher']))
          .send({ version: quiz.body.version })
      ).status,
    ).toBe(200);
    await t.db.collection('chapters').insertOne({
      _id: 'ch-v119',
      name: 'Mozek',
      nameKey: 'mozek',
      modelIds: [modelId],
      content: {
        blocks: [
          {
            id: 'p1',
            type: 'paragraph',
            data: {
              text: `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="${lalok.textureId}" data-area-id="${lalok.areaId}">lalok</mark>`,
            },
          },
        ],
      },
    } as never);
    // The usage projection learns about the quiz through the outbox (QuizModelsChanged).
    await settled(async () => expect((await modelDoc(modelId)).usage.quizzes ?? []).toHaveLength(1));

    // bart starts the attempt: the snapshot names the current files.
    const attempt = await http()
      .post('/api/attempts')
      .set(await auth('bart', ['student']))
      .send({ quizId });
    expect(attempt.status, JSON.stringify(attempt.body)).toBe(201);
    const before = await modelDoc(modelId);
    const oldViewer = before.viewerFileId ?? before.files!.id;
    expect(JSON.stringify(attempt.body)).toContain(oldViewer);
    expect(JSON.stringify(attempt.body)).toContain(first.detail);

    // MOD-019: the preview names question 1 and the chapter's link before anything is saved.
    const second = await tree(5, '#00ff00;Krk\n#123456;Nová\n');
    const preview = await http()
      .post(`/api/models/${modelId}/impact`)
      .set(await auth('alice', ['teacher']))
      .send({ files: second.files });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    // MOD-030: detail.jpg pairs with detail.jpg (same name); Krk keeps its id, Lalok is gone, Nová is new.
    expect(preview.body).toEqual({
      quizzes: [{ quizId, name: 'Lebka', questions: [expect.objectContaining({ number: 1, reason: 'AREA_REMOVED' })] }],
      chapters: [{ chapterId: 'ch-v119', name: 'Mozek', links: 1 }],
      relinked: [expect.objectContaining({ textureId: lalok.textureId, changes: ['texture'] })],
      removed: [{ textureId: lalok.textureId, areaId: lalok.areaId, name: 'Lalok' }],
      added: [{ textureId: lalok.textureId, color: '#123456', name: 'Nová' }],
    });
    expect(JSON.stringify(preview.body)).not.toMatch(/aabbcc/i);

    // The replacement ("Uložit i tak").
    const replaced = await http()
      .put(`/api/models/${modelId}`)
      .set(await auth('alice', ['teacher']))
      .set('Idempotency-Key', key())
      .send({ name: 'Mozek', version: before.version, files: second.files });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(202);
    await waitOperation(replaced.body.id);
    const after = await modelDoc(modelId);
    expect(after.fileIds).not.toContain(oldViewer);
    expect(after.previousTrees?.[0]?.fileIds).toEqual(before.fileIds);

    // FILE-028: bart's running attempt still loads its scene; erik (no attempt) and a guessed id do not.
    expect(await download(modelId, oldViewer, 'bart', ['student'])).toBe(200);
    expect(await download(modelId, first.detail, 'bart', ['student'])).toBe(200);
    expect(await download(modelId, oldViewer, 'erik', ['student'])).toBe(404);
    expect(await download(modelId, first.files.relatedFiles[0]!.uploadId, 'erik', ['student'])).toBe(404);
    expect(await download(modelId, oldViewer, 'dana', ['teacher'])).toBe(200);
    expect(await download(modelId, oldViewer, 'carol', ['admin'])).toBe(200);
    // The new files are the published model's, for everyone.
    expect(await download(modelId, after.fileIds[0]!, 'erik', ['student'])).toBe(200);

    // The attempt is submitted: the result keeps the scene too.
    const submitted = await http()
      .post(`/api/attempts/${attempt.body.attemptId}/submit`)
      .set(await auth('bart', ['student']))
      .set('Idempotency-Key', key())
      .send({ answers: [] });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    await t.db.collection('assessment_attempts').deleteMany({ userId: 'bart' }); // only the result names it now
    expect(await download(modelId, oldViewer, 'bart', ['student'])).toBe(200);

    // MOD-021: once no quiz uses the model, deleting it deletes the older tree too.
    const q = await http()
      .get(`/api/quizzes/${quizId}/summary`)
      .set(await auth('alice', ['teacher']));
    expect(
      (
        await http()
          .delete(`/api/quizzes/${quizId}?version=${q.body.version}`)
          .set(await auth('alice', ['teacher']))
      ).status,
    ).toBe(204);
    await t.db.collection('chapters').deleteOne({ _id: 'ch-v119' } as never);
    await settled(async () => expect((await modelDoc(modelId)).usage.quizzes ?? []).toHaveLength(0));
    // ASM-043: the quiz is gone, bart's result keeps its scene until the model itself is deleted (DEVCR NIT-2).
    expect(await download(modelId, oldViewer, 'bart', ['student'])).toBe(200);
    expect(await download(modelId, first.detail, 'bart', ['student'])).toBe(200);
    expect(await download(modelId, oldViewer, 'erik', ['student'])).toBe(404);
    const last = await modelDoc(modelId);
    expect(
      (
        await http()
          .delete(`/api/models/${modelId}?version=${last.version}`)
          .set(await auth('alice', ['teacher']))
      ).status,
    ).toBe(204);
    const files = t.db.collection('models_files.files');
    expect(await files.countDocuments({ _id: { $in: before.fileIds.map((f) => new ObjectId(f)) } })).toBe(0);
    expect(await t.db.collection(OUTBOX_COLLECTION).countDocuments({ 'envelope.type': 'ModelDeleted' })).toBe(1);
  });
});

// ---------------------------------------------------- PV-2 (#232): older trees kept for results, released by the job

/** A published model with texture areas and a published quiz asking about one of them; returns their ids. */
async function modelWithQuiz(name: string) {
  const first = await tree(11, '#aabbcc;Lalok\n#00ff00;Krk\n');
  const created = await http()
    .post('/api/models')
    .set(await auth('alice', ['teacher']))
    .set('Idempotency-Key', key())
    .send({ name, files: first.files });
  expect(created.status, JSON.stringify(created.body)).toBe(202);
  await waitOperation(created.body.id);
  const modelId = created.body.resource.id as string;
  const pub = await http()
    .post(`/api/models/${modelId}/publish`)
    .set(await auth('alice', ['teacher']))
    .send({ version: 1 });
  expect(pub.status).toBe(200);
  const lalok = await detailArea(modelId);
  const quiz = await http()
    .post('/api/quizzes')
    .set(await auth('alice', ['teacher']))
    .send({
      name,
      description: 'Popis',
      chapterId: null,
      timeLimit: 0,
      maxAttempts: null,
      showCorrectAnswers: false,
      questions: [
        {
          type: 'TEXTURE_CLICK',
          questionText: 'Klikněte na lalok',
          points: 1,
          modelId,
          textureId: lalok.textureId,
          key: { type: 'TEXTURE_CLICK', areaId: lalok.areaId },
        },
      ],
    });
  expect(quiz.status, JSON.stringify(quiz.body)).toBe(201);
  const quizId = quiz.body.id as string;
  const published = await http()
    .post(`/api/quizzes/${quizId}/publish`)
    .set(await auth('alice', ['teacher']))
    .send({ version: quiz.body.version });
  expect(published.status).toBe(200);
  await settled(async () => expect((await modelDoc(modelId)).usage.quizzes ?? []).toHaveLength(1));
  return { modelId, quizId, first };
}

async function deleteQuiz(modelId: string, quizId: string) {
  const q = await http()
    .get(`/api/quizzes/${quizId}/summary`)
    .set(await auth('alice', ['teacher']));
  const res = await http()
    .delete(`/api/quizzes/${quizId}?version=${q.body.version}`)
    .set(await auth('alice', ['teacher']));
  expect(res.status).toBe(204);
  await settled(async () => expect((await modelDoc(modelId)).usage.quizzes ?? []).toHaveLength(0));
}

async function replaceFiles(modelId: string, seed: number) {
  const next = await tree(seed, '#00ff00;Krk\n#123456;Nová\n');
  const doc = await modelDoc(modelId);
  const res = await http()
    .put(`/api/models/${modelId}`)
    .set(await auth('alice', ['teacher']))
    .set('Idempotency-Key', key())
    .send({ name: doc.name, version: doc.version, files: next.files });
  expect(res.status, JSON.stringify(res.body)).toBe(202);
  await waitOperation(res.body.id);
  return modelDoc(modelId);
}

const client = () => app.get<MongoClient>(KIT_MONGO);
const jobOf = (): PreviousTreesJob => ({
  db: client().db(),
  client: client(),
  signal: new AbortController().signal,
  fence: async () => undefined,
});
const ageTrees = (modelId: string) =>
  t.db
    .collection<ModelDocument>(MODELS_COLLECTION)
    .updateOne(
      { _id: new ObjectId(modelId) },
      { $set: { 'previousTrees.$[].retainedAt': new Date(Date.now() - PREVIOUS_TREE_GRACE_MS - 3600_000) } },
    );
const storedCount = (ids: readonly string[]) =>
  t.db.collection('models_files.files').countDocuments({ _id: { $in: ids.map((f) => new ObjectId(f)) } });

describe('PV-2: older trees kept while an attempt or result names them (MOD-026, MOD-027, FILE-028, R89)', () => {
  it('MOD-026: a quiz deleted before the replacement – bart’s result keeps its scene; MOD-027 releases it after the last result', async () => {
    const { modelId, quizId, first } = await modelWithQuiz('Srdce');
    const attempt = await http()
      .post('/api/attempts')
      .set(await auth('bart', ['student']))
      .send({ quizId });
    expect(attempt.status, JSON.stringify(attempt.body)).toBe(201);
    const submitted = await http()
      .post(`/api/attempts/${attempt.body.attemptId}/submit`)
      .set(await auth('bart', ['student']))
      .set('Idempotency-Key', key())
      .send({ answers: [] });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    // ASM-043: deleting the quiz keeps bart's result; no quiz uses the model any more.
    await deleteQuiz(modelId, quizId);
    const before = await modelDoc(modelId);
    const oldViewer = before.viewerFileId ?? before.files!.id;

    const after = await replaceFiles(modelId, 21);
    expect(after.previousTrees?.map((tr) => tr.fileIds)).toEqual([before.fileIds]);
    expect(await download(modelId, oldViewer, 'bart', ['student'])).toBe(200);
    expect(await download(modelId, first.detail, 'bart', ['student'])).toBe(200);
    expect(await download(modelId, oldViewer, 'erik', ['student'])).toBe(404);

    // The daily job keeps the tree while the result names it, past the grace too.
    await ageTrees(modelId);
    const cleanup = app.get(PreviousTreesCleanup);
    expect(await cleanup.run(jobOf())).toMatchObject({ releasedTrees: 0 });
    expect(await storedCount(before.fileIds)).toBe(before.fileIds.length);

    // The last result goes (#110 later): the next run releases the tree and deletes only its own files.
    await t.db.collection('assessment_results').deleteMany({ userId: 'bart' });
    await t.db.collection('assessment_attempts').deleteMany({ userId: 'bart' });
    expect(await cleanup.run(jobOf())).toMatchObject({ releasedTrees: 1, releasedFiles: before.fileIds.length });
    expect(await storedCount(before.fileIds)).toBe(0);
    expect(await storedCount(after.fileIds)).toBe(after.fileIds.length);
    expect((await modelDoc(modelId)).previousTrees).toEqual([]);
    expect(await download(modelId, oldViewer, 'bart', ['student'])).toBe(404);
    expect(await download(modelId, after.fileIds[0]!, 'erik', ['student'])).toBe(200);
  });

  it('MOD-027 (S6): an attempt that starts naming the old tree while the job runs keeps it (real port, re-check in the transaction)', async () => {
    const { modelId, quizId } = await modelWithQuiz('Plíce');
    const before = await modelDoc(modelId);
    // The quiz still uses the model: the replacement keeps the old tree (MOD-020); nobody has an attempt yet.
    const after = await replaceFiles(modelId, 31);
    expect(after.previousTrees).toHaveLength(1);
    await ageTrees(modelId);
    const oldViewer = before.viewerFileId ?? before.files!.id;

    // Between the job's scan and its transaction an attempt is inserted whose snapshot names the old viewer file
    // (it read the model before the switch).
    const port = app.get(AttemptSnapshotFiles);
    const original = port.anySnapshotFile.bind(port);
    const spy = vi.spyOn(port, 'anySnapshotFile').mockImplementation(async (id, files, tx) => {
      const answer = await original(id, files, tx);
      if (tx === undefined && id === modelId)
        await t.db.collection('assessment_attempts').insertOne({
          _id: 'pv2-racing-attempt',
          userId: 'erik',
          quizId,
          state: 'in-progress',
          snapshot: {
            questions: [
              {
                type: 'TEXTURE_CLICK',
                model: { modelId, version: 1, fileId: oldViewer, textures: [] },
              },
            ],
          },
        } as never);
      return answer;
    });
    try {
      expect(await app.get(PreviousTreesCleanup).run(jobOf())).toMatchObject({ releasedTrees: 0 });
    } finally {
      spy.mockRestore();
    }
    expect((await modelDoc(modelId)).previousTrees).toHaveLength(1);
    expect(await storedCount(before.fileIds)).toBe(before.fileIds.length);
    const uploads = await t.db
      .collection(UPLOADS_COLLECTION)
      .find({ _id: { $in: before.fileIds.map((f) => new ObjectId(f)) } })
      .toArray();
    expect(uploads.every((u) => u['state'] === 'retained' && u['modelId'] === modelId)).toBe(true);
    expect(await download(modelId, oldViewer, 'erik', ['student'])).toBe(200);
  });

  it('MOD-027 (S6, grace): an attempt that read the model before the switch and commits after the re-check keeps the tree', async () => {
    const { modelId, quizId } = await modelWithQuiz('Ledviny');
    const before = await modelDoc(modelId);
    const after = await replaceFiles(modelId, 41);
    expect(after.previousTrees).toHaveLength(1);
    const oldViewer = before.viewerFileId ?? before.files!.id;
    // The tree was retired just now (no ageTrees). A start that read the model before the switch commits its
    // snapshot OUTSIDE the cleanup's session, after the in-transaction re-check: snapshot isolation cannot see it,
    // only the grace keeps the tree.
    const racing = {
      _id: 'pv2-late-attempt',
      userId: 'erik',
      quizId,
      state: 'in-progress',
      snapshot: {
        questions: [{ type: 'TEXTURE_CLICK', model: { modelId, version: 1, fileId: oldViewer, textures: [] } }],
      },
    };
    let committed = false;
    const commit = async () => {
      if (committed) return;
      committed = true;
      await t.db.collection('assessment_attempts').insertOne(racing as never);
    };
    const port = app.get(AttemptSnapshotFiles);
    const original = port.anySnapshotFile.bind(port);
    const spy = vi.spyOn(port, 'anySnapshotFile').mockImplementation(async (id, files, tx) => {
      const answer = await original(id, files, tx);
      if (tx !== undefined && id === modelId) await commit();
      return answer;
    });
    try {
      await app.get(PreviousTreesCleanup).run(jobOf());
    } finally {
      spy.mockRestore();
    }
    await commit(); // the start commits anyway, whether or not the job got that far
    expect((await modelDoc(modelId)).previousTrees).toHaveLength(1);
    expect(await storedCount(before.fileIds)).toBe(before.fileIds.length);
    expect(await download(modelId, oldViewer, 'erik', ['student'])).toBe(200);
  });
});

describe('PV-6: stable area ids relink quizzes and chapters (MOD-030, QZ-048, CH-037, ASM-068, MOD-033)', () => {
  /** Replaces the model's tree with one whose detail texture (same file name) has `csv`. */
  async function replaceWith(modelId: string, seed: number, csv: string) {
    const next = await tree(seed, csv);
    const doc = await modelDoc(modelId);
    const preview = await http()
      .post(`/api/models/${modelId}/impact`)
      .set(await auth('alice', ['teacher']))
      .send({ files: next.files });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    const res = await http()
      .put(`/api/models/${modelId}`)
      .set(await auth('alice', ['teacher']))
      .set('Idempotency-Key', key())
      .send({ name: doc.name, version: doc.version, files: next.files });
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    await waitOperation(res.body.id);
    return preview.body as { quizzes: unknown[]; chapters: unknown[]; relinked: unknown[]; removed: unknown[] };
  }
  const quizIssues = async (quizId: string) =>
    (
      await http()
        .get(`/api/quizzes/${quizId}`)
        .set(await auth('alice', ['teacher']))
    ).body.issues;

  it('a renamed, then recoloured area keeps its id: no quiz issue, no lost link; the running attempt grades by its snapshot and its result names the area of its own version', async () => {
    const { modelId, quizId } = await modelWithQuiz('Plíce');
    const lalok = await detailArea(modelId);
    await t.db.collection('chapters').insertOne({
      _id: 'ch-pv6',
      name: 'Plíce',
      nameKey: 'plice',
      modelIds: [modelId],
      content: {
        blocks: [
          {
            id: 'p1',
            type: 'paragraph',
            data: {
              text: `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="${lalok.textureId}" data-area-id="${lalok.areaId}">lalok</mark>`,
            },
          },
        ],
      },
    } as never);
    // bart starts over version 1 (Lalok = #aabbcc).
    const attempt = await http()
      .post('/api/attempts')
      .set(await auth('bart', ['student']))
      .send({ quizId });
    expect(attempt.status, JSON.stringify(attempt.body)).toBe(201);
    const letters = attempt.body.questions[0].letters as { letter: string; color: string }[];
    const letter = letters.find((l) => l.color === '#aabbcc')!.letter;
    // R50: the student sees letters and colours only, never the area ids or names
    expect(JSON.stringify(attempt.body)).not.toMatch(new RegExp(`${lalok.areaId}|Lalok|Krk`));

    // Version 2: Lalok renamed (same colour) → relinked by colour (MOD-030).
    const renamed = await replaceWith(modelId, 31, '#aabbcc;Horní lalok\n#00ff00;Krk\n');
    expect(renamed).toMatchObject({ quizzes: [], chapters: [], removed: [] });
    expect(renamed.relinked).toContainEqual({
      textureId: lalok.textureId,
      areaId: lalok.areaId,
      changes: ['name', 'texture'],
    });
    expect(await detailArea(modelId)).toEqual(lalok);
    expect(await quizIssues(quizId)).toEqual([]);

    // R44 / ASM-068: bart's attempt answers in the lettering of its own snapshot and is graded by it.
    const submitted = await http()
      .post(`/api/attempts/${attempt.body.attemptId}/submit`)
      .set(await auth('bart', ['student']))
      .set('Idempotency-Key', key())
      .send({
        answers: [{ questionId: attempt.body.questions[0].questionId, answer: { type: 'TEXTURE_CLICK', letter } }],
      });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(201);
    expect(submitted.body).toMatchObject({ totalScore: 1, percentage: 100 });
    // MOD-033: the result keeps the area as version 1 named it (the student sees only the name of the own pick, ASM-071).
    const stored = await t.db.collection('assessment_results').findOne({ _id: submitted.body.id } as never);
    expect(stored?.items[0].textureAreas).toEqual({
      chosen: { areaId: lalok.areaId, name: 'Lalok' },
      correct: { areaId: lalok.areaId, name: 'Lalok' },
    });
    const { answerAreaName, ...restOfItem } = submitted.body.items[0];
    expect(answerAreaName).toBe('Lalok');
    expect(JSON.stringify({ ...submitted.body, items: [restOfItem] })).not.toMatch(/textureAreas|Lalok/);

    // Version 3: Horní lalok recoloured (same name) → relinked by name; a new attempt sees the new colour.
    const recoloured = await replaceWith(modelId, 41, '#ffffff;Horní lalok\n#00ff00;Krk\n');
    expect(recoloured).toMatchObject({ quizzes: [], chapters: [], removed: [] });
    expect(recoloured.relinked).toContainEqual({
      textureId: lalok.textureId,
      areaId: lalok.areaId,
      changes: ['color', 'texture'],
    });
    expect(await detailArea(modelId, '#ffffff')).toEqual(lalok);
    expect(await quizIssues(quizId)).toEqual([]);
    const next = await http()
      .post('/api/attempts')
      .set(await auth('erik', ['student']))
      .send({ quizId });
    expect(next.status, JSON.stringify(next.body)).toBe(201);
    expect((next.body.questions[0].letters as { color: string }[]).map((l) => l.color).sort()).toEqual([
      '#00ff00',
      '#ffffff',
    ]);
    await t.db.collection('chapters').deleteOne({ _id: 'ch-pv6' } as never);
  });

  it('a removed area: the quiz needs repair (AREA_NOT_FOUND at key/areaId) and the chapter link is reported lost', async () => {
    const { modelId, quizId } = await modelWithQuiz('Ledviny');
    const lalok = await detailArea(modelId);
    await t.db.collection('chapters').insertOne({
      _id: 'ch-pv6-gone',
      name: 'Ledviny',
      nameKey: 'ledviny',
      modelIds: [modelId],
      content: {
        blocks: [
          {
            id: 'p1',
            type: 'paragraph',
            data: {
              text: `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="${lalok.textureId}" data-area-id="${lalok.areaId}">lalok</mark>`,
            },
          },
        ],
      },
    } as never);
    // Lalok: another colour and another name → no pair, removed.
    const gone = await replaceWith(modelId, 51, '#00ff00;Krk\n#123456;Nová\n');
    expect(gone.quizzes).toEqual([
      { quizId, name: 'Ledviny', questions: [expect.objectContaining({ reason: 'AREA_REMOVED' })] },
    ]);
    expect(gone.chapters).toEqual([{ chapterId: 'ch-pv6-gone', name: 'Ledviny', links: 1 }]);
    expect(gone.removed).toEqual([{ textureId: lalok.textureId, areaId: lalok.areaId, name: 'Lalok' }]);
    expect(await quizIssues(quizId)).toEqual([
      expect.objectContaining({ pointer: '/questions/0/key/areaId', code: 'AREA_NOT_FOUND' }),
    ]);
    await t.db.collection('chapters').deleteOne({ _id: 'ch-pv6-gone' } as never);
  });
});
