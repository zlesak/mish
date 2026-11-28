import { createLocalJWKSet, errors, type JSONWebKeySet, type JWTVerifyGetKey } from 'jose';
import { createBreakerPolicy, type BreakerPolicy } from '../resilience/resilience';

export interface RemoteKeysOptions {
  readonly jwksUri: string;
  readonly timeoutMs: number;
  /** After this age the keys are refetched (default 10 min). */
  readonly cacheMaxAgeMs?: number;
  /**
   * stale-if-error: when a refetch fails, keys up to this old are still used (default 24 h), so a Keycloak outage
   * does not sign everyone out while their tokens are valid (T-B5-07). Beyond it the request gets 503.
   */
  readonly staleIfErrorMs?: number;
  /** Minimum gap between refetches triggered by an unknown kid (a flood of bad kids must not hammer Keycloak). */
  readonly cooldownMs?: number;
  /** Own breaker of the JWKS fetch; the readiness check has its own (HealthService). */
  readonly policy?: BreakerPolicy;
  readonly now?: () => number;
}

/** The realm keys could not be fetched and no usable cached copy exists: an outage (503), not a bad token. */
export class KeysUnavailableError extends Error {
  constructor(cause: unknown) {
    super('realm keys unavailable', { cause });
    this.name = 'KeysUnavailableError';
  }
}

/**
 * Realm JWKS fetched over the internal network (T-B5-02) with a timeout + circuit breaker (AS-07), a cache, a refetch
 * on an unknown `kid` (rate-limited) and stale-if-error.
 */
export function remoteKeys(options: RemoteKeysOptions): JWTVerifyGetKey {
  const now = options.now ?? Date.now;
  const maxAge = options.cacheMaxAgeMs ?? 10 * 60_000;
  const staleIfError = options.staleIfErrorMs ?? 24 * 60 * 60_000;
  const cooldown = options.cooldownMs ?? 30_000;
  const policy = options.policy ?? createBreakerPolicy({ timeoutMs: options.timeoutMs });
  let cached: { keys: JWTVerifyGetKey; fetchedAt: number } | undefined;
  let lastAttempt = Number.NEGATIVE_INFINITY;
  let inflight: Promise<void> | undefined;

  const fetchKeys = async (): Promise<void> => {
    lastAttempt = now();
    const jwks = await policy.execute(async (signal) => {
      const res = await fetch(options.jwksUri, { signal, headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`JWKS answered ${res.status}`);
      const body = (await res.json()) as JSONWebKeySet;
      if (!Array.isArray(body?.keys)) throw new Error('JWKS without keys');
      return body;
    });
    cached = { keys: createLocalJWKSet(jwks), fetchedAt: now() };
  };
  const refresh = (): Promise<void> => {
    inflight ??= fetchKeys().finally(() => (inflight = undefined));
    return inflight;
  };
  /** Fresh enough keys, refreshed when old; stale ones only while a refresh fails and within staleIfError. */
  const usable = async (): Promise<JWTVerifyGetKey> => {
    if (cached === undefined || now() - cached.fetchedAt > maxAge) {
      try {
        await refresh();
      } catch (e) {
        if (cached === undefined || now() - cached.fetchedAt > staleIfError) throw new KeysUnavailableError(e);
      }
    }
    return cached!.keys;
  };

  return async (header, token) => {
    const keys = await usable();
    try {
      return await keys(header, token);
    } catch (e) {
      // Unknown kid: maybe Keycloak rotated its keys. Refetch once per cooldown, then decide.
      if (!(e instanceof errors.JWKSNoMatchingKey) || now() - lastAttempt < cooldown) throw e;
      try {
        await refresh();
      } catch {
        // Keycloak unreachable: the kid stays unknown, so the token is treated as not ours (401), not as an outage.
        throw e;
      }
      return cached!.keys(header, token);
    }
  };
}
