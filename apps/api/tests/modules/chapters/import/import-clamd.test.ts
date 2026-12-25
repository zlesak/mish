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
import { OperationsModule } from '../../../../src/modules/operations';
import { CHAPTERS_COLLECTION } from '../../../../src/modules/chapters/chapter';
import { ChaptersModule } from '../../../../src/modules/chapters/index';
import { ChapterTextSearch, OwnerDirectory } from '../../../../src/modules/chapters/ports';
import { IMPORT_FILES_BUCKET } from '../../../../src/modules/chapters/import/import-store';
import { IMPORT_VIRUS_SCANNER } from '../../../../src/modules/chapters/import/options';
import { bookArchive, buildZip } from './zip.fixture';

// The import against a REAL clamd (Testcontainers, the image of infra/compose.yaml): EICAR inside the archive is found
// (clamd unpacks ZIPs itself), the operation fails MALWARE_DETECTED, no chapter is created and the archive is deleted;
// a clean book passes the same scanner. EICAR is assembled at run time, never committed.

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
        config: testConfig({
          MONGO_URL: t.url,
          QUEUE_POLL_MS: '20',
          OUTBOX_POLL_MS: '50',
          CLEANUP_INTERVAL_S: '86400',
        }),
        matrix: loadMatrix(),
        logger: captureLogger().logger,
        keys: issuer.keys,
      }),
      FlagsModule.forRoot(defaultFlagValues()),
      OperationsModule,
      FakeTextSearchModule,
      ChaptersModule,
    ],
  })
    .overrideProvider(ModelsPublicApi)
    .useValue({
      getPublishedModels: async () => [],
      getAreas: async (id: string) => (id === 'm-pub' ? {} : null),
      findModelIdsByName: async () => [],
      getPictureIds: async () => new Map(),
      getModelNames: async () => new Map(),
      getModelForQuiz: async () => null,
    } satisfies ModelsPublicApi)
    .overrideProvider(OwnerDirectory)
    .useValue({ isTeacher: async () => true, displayNames: async () => new Map(), profiles: async () => new Map() })
    .overrideProvider(IMPORT_VIRUS_SCANNER)
    .useValue(new ClamdScanner({ host: clamd.getHost(), port: clamd.getMappedPort(3310), timeoutMs: 120_000 }))
    .compile();
  app = configureApp(ref.createNestApplication(new ExpressAdapter(createExpress()), { logger: false }));
  await app.listen(0, '127.0.0.1');
});
afterAll(async () => {
  await app?.close();
  await t?.close();
  await clamd?.stop();
});

async function importAndSettle(zip: Buffer, idem: string) {
  const res = await request(app.getHttpServer())
    .post('/api/chapters/imports/moodle')
    .set('Authorization', `Bearer ${await issuer.token({ sub: 'alice', roles: ['teacher'] })}`)
    .set('Idempotency-Key', idem)
    .field('mainModelId', 'm-pub')
    .attach('file', zip, 'kniha.zip');
  expect(res.status).toBe(202);
  await expect
    .poll(async () => (await t.db.collection('operations').findOne({ _id: res.body.id }))?.['state'], {
      timeout: 120_000,
    })
    .toMatch(/succeeded|failed/);
  // The archive is deleted after the final state: wait for the attempt to end, too.
  await expect
    .poll(
      async () =>
        (await t.db.collection<{ _id: string; state: string }>('kit_jobs').findOne({ _id: res.body.id }))?.state,
    )
    .not.toBe('running');
  return (await t.db.collection('operations').findOne({ _id: res.body.id }))!;
}

describe('Moodle import with a real clamd (D3, #86, #115)', () => {
  it('EICAR inside the ZIP → failed MALWARE_DETECTED, no chapter, the archive is deleted', async () => {
    const zip = buildZip([
      { name: 'imsmanifest.xml', data: '<manifest/>' },
      { name: '1/eicar.com', data: EICAR },
    ]);
    const op = await importAndSettle(zip, 'clamd-eicar-abcdef');
    expect(op['state']).toBe('failed');
    expect(op['error']).toMatchObject({ code: 'MALWARE_DETECTED', params: { fileName: 'kniha.zip' } });
    expect(await t.db.collection(CHAPTERS_COLLECTION).countDocuments()).toBe(0);
    expect(await t.db.collection(`${IMPORT_FILES_BUCKET}.files`).countDocuments()).toBe(0);
  });

  it('a clean book passes the same clamd and becomes a draft chapter', async () => {
    const op = await importAndSettle(bookArchive(), 'clamd-book-abcdef');
    expect(op['error']).toBeNull();
    expect(op['state']).toBe('succeeded');
    expect(await t.db.collection(CHAPTERS_COLLECTION).countDocuments()).toBe(1);
  });
});
