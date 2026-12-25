import 'reflect-metadata';
import { Global, Module, type INestApplication } from '@nestjs/common';
import { ExpressAdapter } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, inject, it, vi } from 'vitest';
import { defaultFlagValues } from '@mish/flags';
import { ClamdScanner, loadMatrix, ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig, type TestIssuer } from '@mish/service-kit/testing';
import { testDatabase, withDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { configureApp, createExpress } from '../../../../src/configure-app';
import { runMigrations } from '../../../../src/migrations/run-migrations';
import { FlagsModule } from '../../../../src/modules/flags';
import { ModelsPublicApi } from '../../../../src/modules/models';
import { ChaptersModule } from '../../../../src/modules/chapters/index';
import { ChapterTextSearch, OwnerDirectory } from '../../../../src/modules/chapters/ports';
import { CHAPTER_IMAGES_BUCKET, CHAPTER_IMAGES_COLLECTION } from '../../../../src/modules/chapters/images/image';
import { IMAGE_VIRUS_SCANNER } from '../../../../src/modules/chapters/images/images.service';
import { makePng } from './images.fixture';

// Chapter image upload against a REAL clamd (Testcontainers, the image of infra/compose.yaml; models-clamd.test.ts
// pattern). EICAR cannot be made into a valid image: ClamAV matches the EICAR test string only at the start of a file,
// and a file starting with it is not PNG/JPEG/WebP, so the type check (first, chapter.yaml) refuses it before the scan
// (probed: a PNG with EICAR in a tEXt chunk scans clean). So: the scanner as the upload calls it (the original bytes as
// a Buffer) reports EICAR, an upload of EICAR is refused before anything is stored, and a clean PNG passes the real
// clamd end to end. The refusal path of an infected image (422, audit, nothing stored) is images.test.ts with a fake
// scanner. EICAR is assembled at run time, never committed.

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const CLAMD_IMAGE = 'clamav/clamav-debian:1.5.5';
const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}$', 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'].join('');

@Global()
@Module({
  providers: [{ provide: ChapterTextSearch, useValue: { matchChapterIds: async () => [] } }],
  exports: [ChapterTextSearch],
})
class FakeTextSearchModule {}

let clamd: StartedTestContainer;
let t: TestDatabase;
let app: INestApplication;
let issuer: TestIssuer;

beforeAll(async () => {
  [clamd, t, issuer] = await Promise.all([
    new GenericContainer(CLAMD_IMAGE)
      .withExposedPorts(3310)
      .withWaitStrategy(Wait.forLogMessage('socket found, clamd started'))
      .withStartupTimeout(280_000)
      .start(),
    testDatabase(inject('mongoUrl')),
    createTestIssuer(),
  ]);
  await runMigrations({ url: withDatabase(inject('mongoUrl'), t.db.databaseName) });
  const ref = await Test.createTestingModule({
    imports: [
      ServiceKitModule.forRoot({
        config: testConfig({ MONGO_URL: t.url, WORKERS_ENABLED: 'false' }),
        matrix: loadMatrix(),
        logger: captureLogger().logger,
        keys: issuer.keys,
      }),
      FlagsModule.forRoot(defaultFlagValues()),
      FakeTextSearchModule,
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue({
      getPublishedModels: async () => [],
      getAreas: async () => ({}),
      findModelIdsByName: async () => [],
      getPictureIds: async () => new Map(),
      getModelNames: async () => new Map(),
      getModelForQuiz: async () => null,
    } satisfies ModelsPublicApi)
    .overrideProvider(OwnerDirectory)
    .useValue({ isTeacher: async () => true, displayNames: async () => new Map(), profiles: async () => new Map() })
    .overrideProvider(IMAGE_VIRUS_SCANNER)
    .useValue(new ClamdScanner({ host: clamd.getHost(), port: clamd.getMappedPort(3310), timeoutMs: 120_000 }))
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.init();
});
afterAll(async () => {
  await app?.close();
  await t?.close();
  await clamd?.stop();
});

const upload = async (bytes: Buffer) =>
  request(app.getHttpServer())
    .post('/api/chapters/images')
    .set('Authorization', `Bearer ${await issuer.token({ sub: 'alice', roles: ['teacher'] })}`)
    .attach('file', bytes, 'a.png');

describe('chapter image upload with a real clamd (D3, R58)', () => {
  it('the clamd client reports EICAR in a Buffer (how ingest scans); an EICAR upload is refused, nothing stored', async () => {
    const scanner = new ClamdScanner({ host: clamd.getHost(), port: clamd.getMappedPort(3310), timeoutMs: 120_000 });
    expect(await scanner.scan(Buffer.from(EICAR))).toMatchObject({ verdict: 'infected' });
    const res = await upload(Buffer.from(EICAR));
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('IMAGE_INVALID');
    expect(await t.db.collection(CHAPTER_IMAGES_COLLECTION).countDocuments()).toBe(0);
    expect(await t.db.collection(`${CHAPTER_IMAGES_BUCKET}.files`).countDocuments()).toBe(0);
  });

  it('a clean PNG passes the same clamd and is stored', async () => {
    const res = await upload(makePng(4, 3));
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(await t.db.collection(CHAPTER_IMAGES_COLLECTION).countDocuments()).toBe(1);
  });
});
