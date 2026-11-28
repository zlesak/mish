import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config';

const valid = {
  OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
  MONGO_URL: 'mongodb://mish:local-dev-only-mongo-app@mongo:27017/mish?replicaSet=rs0',
};

describe('loadConfig (KD-05)', () => {
  it('fills defaults and derives the JWKS URI from the issuer', () => {
    const c = loadConfig(valid);
    expect(c.PORT).toBe(3100);
    expect(c.OIDC_AUDIENCE).toBe('mish-api');
    expect(c.OIDC_JWKS_URI).toBe('https://localhost:9443/auth/realms/mish/protocol/openid-connect/certs');
    expect(c.NODE_ENV).toBe('production');
  });

  it('async defaults: workers on, model-processing 1 at a time, shutdown grace below docker’s 10 s stop timeout', () => {
    const c = loadConfig(valid);
    expect(c.WORKERS_ENABLED).toBe(true);
    expect(c.QUEUE_MODEL_PROCESSING_CONCURRENCY).toBe(1);
    expect(c.QUEUE_SHUTDOWN_GRACE_MS).toBeLessThan(10_000);
    expect(loadConfig({ ...valid, WORKERS_ENABLED: 'false' }).WORKERS_ENABLED).toBe(false);
    expect(() => loadConfig({ ...valid, WORKERS_ENABLED: 'yes' })).toThrow(/WORKERS_ENABLED/);
  });

  it('keeps PORT off the shell dev port 3000 by default (Keycloak redirect URI belongs to the shell)', () => {
    expect(loadConfig(valid).PORT).not.toBe(3000);
    expect(loadConfig({ ...valid, PORT: '8081' }).PORT).toBe(8081);
  });

  it.each([
    ['missing issuer', { MONGO_URL: valid.MONGO_URL }, 'OIDC_ISSUER'],
    ['issuer not a URL', { ...valid, OIDC_ISSUER: 'mish' }, 'OIDC_ISSUER'],
    ['missing Mongo', { OIDC_ISSUER: valid.OIDC_ISSUER }, 'MONGO_URL'],
    ['Mongo not a mongodb URL', { ...valid, MONGO_URL: 'http://mongo' }, 'MONGO_URL'],
    ['PORT out of range', { ...valid, PORT: '70000' }, 'PORT'],
    ['PORT not a number', { ...valid, PORT: 'abc' }, 'PORT'],
    ['unknown log level', { ...valid, LOG_LEVEL: 'chatty' }, 'LOG_LEVEL'],
  ])('refuses %s and names the variable', (_, env, variable) => {
    expect(() => loadConfig(env)).toThrow(ConfigError);
    expect(() => loadConfig(env)).toThrow(new RegExp(variable));
  });

  it('never echoes a value (it may be a secret)', () => {
    try {
      loadConfig({ ...valid, MONGO_URL: 'http://user:s3cret-value@mongo' });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain('s3cret-value');
    }
  });
});
