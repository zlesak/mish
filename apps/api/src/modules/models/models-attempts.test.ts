import 'reflect-metadata';
import { Readable } from 'node:stream';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { ObjectId } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import {
  loadMatrix,
  OUTBOX_COLLECTION,
  ServiceKitModule,
  type ScanVerdict,
  type VirusScanner,
} from '@mish/service-kit';
import { captureLogger, ciMs, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { defaultFlagValues } from '@mish/flags';
import { configureApp, createExpress } from '../../configure-app';
import { runMigrations } from '../../migrations/run-migrations';
import { AssessmentModule } from '../assessment';
import { ChaptersModule, ChapterTextSearch, ModelChapterAreaLinksModule } from '../chapters';
import { FlagsModule } from '../flags';
import { QuizzesModule } from '../quizzes';
import { MODELS_COLLECTION, type ModelDocument } from './model';
import { ModelsModule } from './index';
import { MODELS_OPTIONS, modelsOptionsSchema, VIRUS_SCANNER } from './options';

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

function glb(size: number): Buffer {
  const b = Buffer.alloc(size);
  b.write('glTF', 0, 'latin1');
  b.writeUInt32LE(2, 4);
  b.writeUInt32LE(size, 8);
  return b;
}
const jpeg = (fill: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(60, fill)]);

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
            textureId: first.detail,
            key: { type: 'TEXTURE_CLICK', areaColor: '#aabbcc' },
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
              text: `<mark class="texture-link" data-model-id="${modelId}" data-texture-id="${first.detail}" data-color="#aabbcc">lalok</mark>`,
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
    expect(preview.body).toEqual({
      quizzes: [
        { quizId, name: 'Lebka', questions: [expect.objectContaining({ number: 1, reason: 'TEXTURE_REMOVED' })] },
      ],
      chapters: [{ chapterId: 'ch-v119', name: 'Mozek', links: 1 }],
    });
    expect(JSON.stringify(preview.body)).not.toMatch(/aabbcc|lalok/i);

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
