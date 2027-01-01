import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { FlagConfigError } from '@mish/flags';
import { captureLogger, createTestIssuer } from '@mish/service-kit/testing';
import { createApp } from '../../../src/create-app';

const env = {
  NODE_ENV: 'test',
  OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
  OIDC_JWKS_URI: 'http://127.0.0.1:9/auth/realms/mish/protocol/openid-connect/certs',
  MONGO_URL: 'mongodb://127.0.0.1:9/mish',
};

let app: INestApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(extra: Record<string, string> = {}) {
  const issuer = await createTestIssuer();
  const log = captureLogger();
  ({ app } = await createApp({ ...env, ...extra }, { keys: issuer.keys, logger: log.logger }));
  await app.init();
  return { http: () => request(app!.getHttpServer()), issuer, log };
}

describe('GET /api/flags (public, R22)', () => {
  it('returns the web flags from FEATURE_FLAGS with a short public cache', async () => {
    const { http } = await start({ FEATURE_FLAGS: '{"rum":false}' });
    const res = await http().get('/api/flags');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      rum: false,
      'chapters.moodle-import': true,
      'analytics.client': false,
      'analytics.reading-time': true,
    });
    expect(res.headers['cache-control']).toBe('public, max-age=60');
  });

  it('without FEATURE_FLAGS the typed defaults apply', async () => {
    const { http } = await start();
    expect((await http().get('/api/flags')).body).toEqual({
      rum: true,
      'chapters.moodle-import': true,
      'analytics.client': false,
      'analytics.reading-time': true,
    });
  });

  it('the answer does not depend on who asks: no token, a valid token, a broken token', async () => {
    const { http, issuer } = await start();
    const token = await issuer.token({ sub: 'alice-sub', roles: ['student', 'teacher', 'admin'] });
    const answers = await Promise.all([
      http().get('/api/flags'),
      http().get('/api/flags').set('Authorization', `Bearer ${token}`),
      http().get('/api/flags').set('Authorization', 'Bearer not-a-token'),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(200);
      expect(res.body).toEqual(answers[0]!.body);
      expect(res.headers['cache-control']).toBe(answers[0]!.headers['cache-control']);
    }
  });

  it('an unknown flag in FEATURE_FLAGS stops the app from starting (KD-05)', async () => {
    await expect(createApp({ ...env, FEATURE_FLAGS: '{"rumm":false}' })).rejects.toThrow(FlagConfigError);
  });
});
