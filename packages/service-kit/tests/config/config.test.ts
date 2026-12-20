import { describe, expect, it } from 'vitest';
import { DEV_ANALYTICS_LEARNER_KEY } from '../../src/learning/learner-key';
import { OUTBOX_DEAD_RETENTION_DAYS_DEFAULT } from '../../src/outbox/relay';
import { ConfigError, loadConfig, mongoServerSelectionTimeoutMs } from '../../src/config/config';

// NODE_ENV defaults to production, which requires the learner key (AN-001).
const valid = {
  OIDC_ISSUER: 'https://localhost:9443/auth/realms/mish',
  MONGO_URL: 'mongodb://mish:local-dev-only-mongo-app@mongo:27017/mish?replicaSet=rs0',
  ANALYTICS_LEARNER_KEY: 'test-learner-key-0000000000000000',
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

  it('AN-001: ANALYTICS_LEARNER_KEY is required in production (≥ 32 characters, never the development key); a fixed key elsewhere', () => {
    const { ANALYTICS_LEARNER_KEY: _key, ...withoutKey } = valid;
    expect(() => loadConfig(withoutKey)).toThrow(/ANALYTICS_LEARNER_KEY: required in production/);
    expect(() => loadConfig({ ...valid, ANALYTICS_LEARNER_KEY: 'k'.repeat(31) })).toThrow(/ANALYTICS_LEARNER_KEY/);
    expect(() => loadConfig({ ...valid, ANALYTICS_LEARNER_KEY: DEV_ANALYTICS_LEARNER_KEY })).toThrow(
      /ANALYTICS_LEARNER_KEY: the development key is not allowed/,
    );
    // A key from the public repo (the staging template's style) would let anyone re-identify learners (N4).
    expect(() => loadConfig({ ...valid, ANALYTICS_LEARNER_KEY: 'local-staging-only-analytics-key-0000' })).toThrow(
      /ANALYTICS_LEARNER_KEY: a public example key is not allowed/,
    );
    expect(() => loadConfig({ ...valid, ANALYTICS_LEARNER_KEY: '' })).toThrow(/ANALYTICS_LEARNER_KEY/);
    expect(loadConfig({ ...valid, ANALYTICS_LEARNER_KEY: 'k'.repeat(32) }).ANALYTICS_LEARNER_KEY).toBe('k'.repeat(32));
    for (const NODE_ENV of ['development', 'test'])
      expect(loadConfig({ ...withoutKey, NODE_ENV }).ANALYTICS_LEARNER_KEY).toBe(DEV_ANALYTICS_LEARNER_KEY);
    expect(() => loadConfig({ ...withoutKey, NODE_ENV: 'test', ANALYTICS_LEARNER_KEY: 'short' })).toThrow(
      /ANALYTICS_LEARNER_KEY/,
    );
  });

  it('never echoes the learner key in a configuration error', () => {
    try {
      loadConfig({ ...valid, ANALYTICS_LEARNER_KEY: 'short-secret-kanarek' });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain('short-secret-kanarek');
    }
  });

  it('ANALYTICS_EXPORT_ORIGIN is optional and must be an http(s) URL', () => {
    expect(loadConfig(valid).ANALYTICS_EXPORT_ORIGIN).toBeUndefined();
    expect(loadConfig({ ...valid, ANALYTICS_EXPORT_ORIGIN: 'https://mish.example.cz' }).ANALYTICS_EXPORT_ORIGIN).toBe(
      'https://mish.example.cz',
    );
    expect(() => loadConfig({ ...valid, ANALYTICS_EXPORT_ORIGIN: 'mish' })).toThrow(/ANALYTICS_EXPORT_ORIGIN/);
  });

  it('OUTBOX_DEAD_RETENTION_DAYS: 365 by default, 7..395 (≥ a week for the operator, ≤ the learning events’ retention, #317)', () => {
    expect(loadConfig(valid).OUTBOX_DEAD_RETENTION_DAYS).toBe(OUTBOX_DEAD_RETENTION_DAYS_DEFAULT);
    expect(loadConfig({ ...valid, OUTBOX_DEAD_RETENTION_DAYS: '30' }).OUTBOX_DEAD_RETENTION_DAYS).toBe(30);
    expect(loadConfig({ ...valid, OUTBOX_DEAD_RETENTION_DAYS: '395' }).OUTBOX_DEAD_RETENTION_DAYS).toBe(395);
    for (const bad of ['396', '6', '0', '30.5', 'never'])
      expect(() => loadConfig({ ...valid, OUTBOX_DEAD_RETENTION_DAYS: bad })).toThrow(/OUTBOX_DEAD_RETENTION_DAYS/);
  });

  it('MONGO_SERVER_SELECTION_TIMEOUT_MS: unset = OUTBOUND_TIMEOUT_MS, else its own value, 100..60 000 ms (#497)', () => {
    expect(loadConfig(valid).MONGO_SERVER_SELECTION_TIMEOUT_MS).toBeUndefined();
    expect(mongoServerSelectionTimeoutMs(loadConfig(valid))).toBe(2_000);
    expect(mongoServerSelectionTimeoutMs(loadConfig({ ...valid, OUTBOUND_TIMEOUT_MS: '300' }))).toBe(300);
    const own = loadConfig({ ...valid, OUTBOUND_TIMEOUT_MS: '300', MONGO_SERVER_SELECTION_TIMEOUT_MS: '30000' });
    expect(mongoServerSelectionTimeoutMs(own)).toBe(30_000);
    for (const edge of ['100', '60000'])
      expect(loadConfig({ ...valid, MONGO_SERVER_SELECTION_TIMEOUT_MS: edge }).MONGO_SERVER_SELECTION_TIMEOUT_MS).toBe(
        Number(edge),
      );
    for (const bad of ['99', '60001', '0', '-1', '1.5', 'soon', ''])
      expect(() => loadConfig({ ...valid, MONGO_SERVER_SELECTION_TIMEOUT_MS: bad })).toThrow(
        /MONGO_SERVER_SELECTION_TIMEOUT_MS/,
      );
  });
});
