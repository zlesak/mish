import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { Controller, Get, Module, Res, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Response } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseMatrix } from '../../src/authz/matrix';
import { ProblemException } from '../../src/result/problem';
import { Public } from '../../src/nest/decorators';
import { applyServiceKit, ServiceKitModule } from '../../src/nest/service-kit.module';
import { captureLogger, createTestIssuer, testConfig } from '../../src/testing';

const matrix = parseMatrix(fs.readFileSync(path.join(__dirname, '../authz/__fixtures__/sample-matrix.yaml'), 'utf8'));

@Controller()
class StreamingController {
  @Get('health')
  @Public()
  async broken(@Res() res: Response): Promise<void> {
    res.status(200).write('the first half');
    await Promise.resolve();
    throw new Error('the source of the stream failed');
  }

  @Get('ping')
  @Public()
  async refused(@Res() res: Response): Promise<void> {
    res.status(200).write('the first half');
    await Promise.resolve();
    throw new ProblemException({ code: 'NOT_FOUND' });
  }
}

@Module({ controllers: [StreamingController] })
class StreamingModule {}

describe('ProblemFilter after the answer has started (#737)', () => {
  let app: INestApplication;
  const logs = captureLogger();

  beforeAll(async () => {
    const issuer = await createTestIssuer();
    const module = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({
          config: testConfig({ WORKERS_ENABLED: 'false' }),
          matrix,
          keys: issuer.keys,
          logger: logs.logger,
        }),
        StreamingModule,
      ],
    }).compile();
    app = module.createNestApplication();
    applyServiceKit(app);
    await app.init();
  });
  afterAll(() => app?.close());

  it('logs the failure and cuts the response off, so that it does not look complete', async () => {
    await expect(request(app.getHttpServer()).get('/health').timeout(3_000)).rejects.toThrow(/aborted|hang up/i);
    expect(
      logs
        .lines()
        .filter((l) => l['log.level'] === 'error')
        .map((l) => l['message']),
    ).toEqual(['request failed']);
  });

  it('logs a refusal too: nothing else would say why the answer was cut off', async () => {
    await expect(request(app.getHttpServer()).get('/ping').timeout(3_000)).rejects.toThrow(/aborted|hang up/i);
    expect(logs.lines().map((l) => l['message'])).toContain('request failed after the answer had started');
  });
});
