import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { defaultFlagValues } from '@mish/flags';
import { ServiceKitModule } from '@mish/service-kit';
import { captureLogger, createTestIssuer, testConfig } from '@mish/service-kit/testing';
import { configureApp } from '../../../src/configure-app';
import { FlagsModule } from '../../../src/modules/flags';
import { RumModule } from '../../../src/modules/rum/rum.module';

const batchOf = (n: number) => ({
  release: '1.0.0',
  route: '/',
  events: Array.from({ length: n }, () => ({ type: 'vital', name: 'LCP', value: 1, rating: 'good' })),
});

describe('RUM global safety cap on log lines (T-B1-06, F6; per-IP limit_req zone=rum is nginx, W11)', () => {
  it('counts events, not batches: a batch that would pass the budget → 429, nothing written; a new window accepts again', async () => {
    let clock = 1_000_000;
    const log = captureLogger();
    const ref = await Test.createTestingModule({
      imports: [
        ServiceKitModule.forRoot({ config: testConfig(), logger: log.logger, keys: (await createTestIssuer()).keys }),
        FlagsModule.forRoot(defaultFlagValues()),
        RumModule.register({ maxEventsPerWindow: 5, windowMs: 60_000, now: () => clock }),
      ],
    }).compile();
    const app = configureApp(ref.createNestApplication({ logger: false }));
    await app.init();
    const post = (n: number) => request(app.getHttpServer()).post('/api/rum').send(batchOf(n));
    const vitals = () => log.lines().filter((l) => l['message'] === 'rum vital').length;

    expect((await post(3)).status).toBe(204);
    const over = await post(3);
    expect(over.status).toBe(429);
    expect(over.headers['retry-after']).toBe('60');
    expect(over.body).toMatchObject({ status: 429, title: 'Too many requests', code: 'REQUEST_INVALID' });
    expect(vitals()).toBe(3);
    // The rest of the budget still takes a smaller batch.
    expect((await post(2)).status).toBe(204);
    expect(vitals()).toBe(5);
    clock += 30_000;
    const full = await post(1);
    expect(full.status).toBe(429);
    expect(full.headers['retry-after']).toBe('30');
    expect(log.lines().filter((l) => l['event.action'] === 'rate-limited')).toHaveLength(1);

    clock += 30_000;
    expect((await post(3)).status).toBe(204);
    expect(vitals()).toBe(8);
    await app.close();
  });
});
