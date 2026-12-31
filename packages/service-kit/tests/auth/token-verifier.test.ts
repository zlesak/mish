import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { base64url, SignJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestIssuer, TEST_AUDIENCE, TEST_ISSUER, type TestIssuer } from '../../src/testing';
import { remoteKeys } from '../../src/auth/jwks';
import { bearerToken, TokenVerifier } from '../../src/auth/token-verifier';

let issuer: TestIssuer;
let verifier: TokenVerifier;

beforeAll(async () => {
  issuer = await createTestIssuer();
  verifier = new TokenVerifier({
    issuer: TEST_ISSUER,
    audience: TEST_AUDIENCE,
    clockToleranceSeconds: 5,
    keys: issuer.keys,
  });
});

async function rejection(token: string | undefined) {
  const r = await verifier.verify(token);
  return r.ok ? 'accepted' : r.error.rejection;
}

describe('TokenVerifier (T-B5-02)', () => {
  it('accepts a realm token: sub and realm roles (AUTH-001, AUTH-003)', async () => {
    const r = await verifier.verify(
      await issuer.token({ sub: 'alice-sub', roles: ['student', 'teacher', 'offline_access'] }),
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.sub).toBe('alice-sub');
      expect([...r.value.roles].sort()).toEqual(['student', 'teacher']);
    }
  });

  it('accepts a subject of 255 characters (OIDC Core §2) and rejects a longer one', async () => {
    expect(await rejection(await issuer.token({ sub: 's'.repeat(255) }))).toBe('accepted');
    expect(await rejection(await issuer.token({ sub: 's'.repeat(256) }))).toBe('claims');
  });

  it('rejects an invalid signature (key the realm does not publish, same kid)', async () => {
    expect(await rejection(await issuer.forgedToken())).toBe('signature');
  });

  it('rejects a tampered payload', async () => {
    const [h, , s] = (await issuer.token({ roles: ['student'] })).split('.');
    const payload = base64url.encode(
      JSON.stringify({
        sub: 'bart-sub',
        iss: TEST_ISSUER,
        aud: TEST_AUDIENCE,
        exp: 9_999_999_999,
        realm_access: { roles: ['admin'] },
      }),
    );
    expect(await rejection(`${h}.${payload}.${s}`)).toBe('signature');
  });

  it('rejects an expired token (beyond the clock tolerance)', async () => {
    expect(await rejection(await issuer.token({ expiresIn: -60 }))).toBe('expired');
  });

  it('accepts a token expired within the 5 s tolerance', async () => {
    expect(await rejection(await issuer.token({ expiresIn: -2 }))).toBe('accepted');
  });

  it('rejects a token that is not valid yet (nbf)', async () => {
    expect(await rejection(await issuer.token({ notBefore: 120 }))).toBe('not-yet-valid');
  });

  it('rejects a foreign issuer (another realm)', async () => {
    expect(await rejection(await issuer.token({ issuer: 'https://localhost:9443/auth/realms/other' }))).toBe('claims');
  });

  it('rejects another audience (token for another client)', async () => {
    expect(await rejection(await issuer.token({ audience: 'account' }))).toBe('claims');
  });

  it('rejects alg none', async () => {
    const header = base64url.encode(JSON.stringify({ alg: 'none', typ: 'JWT' }));
    const payload = base64url.encode(
      JSON.stringify({ sub: 'x', iss: TEST_ISSUER, aud: TEST_AUDIENCE, exp: 9_999_999_999 }),
    );
    expect(await rejection(`${header}.${payload}.`)).not.toBe('accepted');
  });

  it('rejects an HMAC token even if the key source hands out a shared secret (only RS256/ES256)', async () => {
    const secret = new TextEncoder().encode('a-shared-secret-that-is-long-enough-32b');
    const token = await new SignJWT({ sub: 'x' })
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(TEST_ISSUER)
      .setAudience(TEST_AUDIENCE)
      .setExpirationTime('5m')
      .sign(secret);
    const lax = new TokenVerifier({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      clockToleranceSeconds: 5,
      keys: async () => secret,
    });
    const r = await lax.verify(token);
    expect(r.ok ? 'accepted' : r.error.rejection).toBe('algorithm');
  });

  it('rejects a realm-signed token without exp (W4-6)', async () => {
    const issuerKeys = issuer;
    const token = await issuerKeys.token({ claims: {}, expiresIn: 300, withoutExp: true });
    expect(await rejection(token)).toBe('claims');
  });

  it('rejects a missing or malformed token', async () => {
    expect(await rejection(undefined)).toBe('missing');
    expect(await rejection('not-a-jwt')).toBe('malformed');
  });

  it('bearerToken reads only "Bearer <jwt>"', () => {
    expect(bearerToken('Bearer a.b.c')).toBe('a.b.c');
    expect(bearerToken('bearer a.b.c')).toBe('a.b.c');
    expect(bearerToken('BEARER a.b.c')).toBe('a.b.c');
    expect(bearerToken('Basic dXNlcjpwYXNz')).toBeUndefined();
    expect(bearerToken(undefined)).toBeUndefined();
  });
});

describe('remoteKeys (JWKS over HTTP, AS-07)', () => {
  let server: http.Server;
  let url: string;
  let hits = 0;
  let down = false;

  beforeAll(async () => {
    server = http.createServer((_, res) => {
      hits++;
      if (down) {
        res.statusCode = 503;
        res.end();
        return;
      }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(issuer.jwks));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/certs`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('verifies with keys fetched from the realm JWKS and caches them', async () => {
    const v = new TokenVerifier({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      clockToleranceSeconds: 5,
      keys: remoteKeys({ jwksUri: url, timeoutMs: 500 }),
    });
    const before = hits;
    expect((await v.verify(await issuer.token())).ok).toBe(true);
    expect((await v.verify(await issuer.token())).ok).toBe(true);
    expect(hits - before).toBe(1);
  });

  it('stale-if-error: once fetched, keys keep working past their max age while Keycloak is down (W4-7)', async () => {
    let now = 1_000_000;
    const v = new TokenVerifier({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      clockToleranceSeconds: 5,
      keys: remoteKeys({
        jwksUri: url,
        timeoutMs: 500,
        cacheMaxAgeMs: 60_000,
        staleIfErrorMs: 3_600_000,
        now: () => now,
      }),
    });
    expect((await v.verify(await issuer.token())).ok).toBe(true);
    down = true;
    now += 10 * 60_000; // past max age: a refresh is attempted, fails, the stale keys are used
    const before = hits;
    expect((await v.verify(await issuer.token())).ok).toBe(true);
    expect(hits - before).toBe(1);
    now += 2 * 3_600_000; // past stale-if-error: no keys to trust any more
    expect(await rejection2(v, await issuer.token())).toBe('keys-unavailable');
    down = false;
  });

  it('a JWKS outage is "keys-unavailable" (→ 503), and the breaker stops calling after repeated failures', async () => {
    down = true;
    const v = new TokenVerifier({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      clockToleranceSeconds: 5,
      keys: remoteKeys({ jwksUri: url, timeoutMs: 500 }),
    });
    const before = hits;
    for (let i = 0; i < 8; i++) expect(await rejection2(v, await issuer.token())).toBe('keys-unavailable');
    // 5 consecutive failures open the circuit; the remaining calls are refused without reaching Keycloak.
    expect(hits - before).toBe(5);
    down = false;
  });
});

async function rejection2(v: TokenVerifier, token: string) {
  const r = await v.verify(token);
  return r.ok ? 'accepted' : r.error.rejection;
}

describe('remoteKeys: unknown kid, rate limit, single-flight (R2-3)', () => {
  let server: http.Server;
  let url: string;
  let hits = 0;
  let down = false;
  let served: { keys: unknown[] } = { keys: [] };
  let rotated: TestIssuer;
  let stranger: TestIssuer;

  beforeAll(async () => {
    rotated = await createTestIssuer({ kid: 'rotated-key' });
    stranger = await createTestIssuer({ kid: 'stranger-key' });
    server = http.createServer((_, res) => {
      hits++;
      if (down) {
        res.statusCode = 503;
        res.end();
        return;
      }
      // A little latency so concurrent callers overlap.
      setTimeout(() => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(served));
      }, 20);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/certs`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  function verifier(now: () => number) {
    return new TokenVerifier({
      issuer: TEST_ISSUER,
      audience: TEST_AUDIENCE,
      clockToleranceSeconds: 5,
      keys: remoteKeys({ jwksUri: url, timeoutMs: 500, cacheMaxAgeMs: 60_000, cooldownMs: 30_000, now }),
    });
  }

  it('picks up a rotated key: an unknown kid triggers one refetch (after the cooldown)', async () => {
    let now = 5_000_000;
    down = false;
    served = { keys: [...issuer.jwks.keys] };
    const v = verifier(() => now);
    expect((await v.verify(await issuer.token())).ok).toBe(true);
    served = { keys: [...issuer.jwks.keys, ...rotated.jwks.keys] };
    now += 31_000;
    const before = hits;
    expect((await v.verify(await rotated.token())).ok).toBe(true);
    expect(hits - before).toBe(1);
  });

  it('50 tokens with an unknown kid cause at most one refetch within the cooldown', async () => {
    let now = 6_000_000;
    down = false;
    served = { keys: [...issuer.jwks.keys] };
    const v = verifier(() => now);
    expect((await v.verify(await issuer.token())).ok).toBe(true);
    now += 31_000;
    const before = hits;
    for (let i = 0; i < 50; i++) expect((await v.verify(await stranger.token())).ok).toBe(false);
    expect(hits - before).toBeLessThanOrEqual(1);
  });

  it('10 concurrent requests on a stale cache share one fetch (single-flight)', async () => {
    let now = 7_000_000;
    down = false;
    served = { keys: [...issuer.jwks.keys] };
    const v = verifier(() => now);
    expect((await v.verify(await issuer.token())).ok).toBe(true);
    now += 61_000;
    const tokens = await Promise.all(Array.from({ length: 10 }, () => issuer.token()));
    const before = hits;
    const results = await Promise.all(tokens.map((t) => v.verify(t)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(hits - before).toBe(1);
  });

  it('an unknown kid while Keycloak is down stays a bad token (401), not an outage', async () => {
    let now = 8_000_000;
    down = false;
    served = { keys: [...issuer.jwks.keys] };
    const v = verifier(() => now);
    expect((await v.verify(await issuer.token())).ok).toBe(true);
    down = true;
    now += 31_000;
    const r = await v.verify(await stranger.token());
    expect(r.ok ? 'accepted' : r.error.rejection).toBe('signature');
    down = false;
  });
});
