import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { Controller, Get, Inject, Module, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { MongoDBContainer, type StartedMongoDBContainer } from '@testcontainers/mongodb';
import type { MongoClient } from 'mongodb';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseMatrix } from '../../src/authz/matrix';
import { Public } from '../../src/nest/decorators';
import { applyServiceKit, ServiceKitModule } from '../../src/nest/service-kit.module';
import { KIT_MONGO } from '../../src/nest/tokens';
import { captureLogger, createTestIssuer, testConfig } from '../../src/testing';
import { MONGO_IMAGE } from '../../src/testing/mongo';

const matrix = parseMatrix(fs.readFileSync(path.join(__dirname, '../authz/__fixtures__/sample-matrix.yaml'), 'utf8'));

// Probe paths: the only ones a test route may leave without a token and an operation (RouteCheck).
@Controller('health')
class ThingsController {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {}

  @Get()
  @Public()
  async list(): Promise<{ total: number }> {
    return { total: await this.mongo.db().collection('things').countDocuments() };
  }

  @Get('live')
  @Public()
  async duplicate(): Promise<void> {
    const things = this.mongo.db().collection<{ _id: string }>('things');
    await things.insertMany([{ _id: 'same' }, { _id: 'same' }]);
  }
}

@Module({ controllers: [ThingsController] })
class ThingsModule {}

// A real mongod of this file's own: it is paused, which the shared one of the other files must never be.
describe('the database does not answer (#723)', () => {
  let container: StartedMongoDBContainer;
  let app: INestApplication;
  const logs = captureLogger();

  beforeAll(async () => {
    container = await new MongoDBContainer(MONGO_IMAGE).start();
    const issuer = await createTestIssuer();
    const module = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({
          config: testConfig({
            MONGO_URL: `${container.getConnectionString()}/outage?directConnection=true`,
            // As in production: a request in flight waits one server selection after the connection is given up, and
            // the generous one of the tests would be most of the time measured here.
            MONGO_SERVER_SELECTION_TIMEOUT_MS: '2000',
          }),
          matrix,
          keys: issuer.keys,
          logger: logs.logger,
        }),
        ThingsModule,
      ],
    }).compile();
    app = module.createNestApplication();
    applyServiceKit(app);
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await container?.stop();
  });

  const docker = (command: 'pause' | 'unpause') => execFileSync('docker', [command, container.getId()]);

  it('keeps a duplicate key what it is', async () => {
    const res = await request(app.getHttpServer()).get('/health/live');
    expect(res.status).toBe(500);
    expect(res.body.code).toBe('INTERNAL_ERROR');
  });

  it('answers 503 with Retry-After well before the gateway gives up, and works again afterwards', async () => {
    expect((await request(app.getHttpServer()).get('/health')).status).toBe(200);
    docker('pause');
    try {
      // The request in flight when it stops answering, then one that comes later.
      for (const limit of [45_000, 15_000]) {
        const started = Date.now();
        const res = await request(app.getHttpServer()).get('/health');
        expect(res.status).toBe(503);
        expect(res.type).toBe('application/problem+json');
        expect(res.body.code).toBe('SERVICE_UNAVAILABLE');
        expect(res.headers['retry-after']).toBe('5');
        expect(Date.now() - started).toBeLessThan(limit);
      }
      expect(logs.lines().some((line) => line['message'] === 'database unavailable')).toBe(true);
    } finally {
      docker('unpause');
    }
    await expect
      .poll(async () => (await request(app.getHttpServer()).get('/health')).status, { timeout: 30_000 })
      .toBe(200);
  }, 120_000);
});
