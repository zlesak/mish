import type { MongoClient } from 'mongodb';
import { createBreakerPolicy, type BreakerPolicy } from '../resilience/resilience';

/** One dependency readiness depends on. `check` rejects when the dependency is not usable. */
export interface HealthCheck {
  readonly name: string;
  check(signal: AbortSignal): Promise<void>;
}

/**
 * The answer of the anonymous readiness probe: only UP/DOWN per dependency. Why a check failed goes to the log, never
 * to the response (W4-4).
 */
export interface Readiness {
  readonly status: 'UP' | 'DOWN';
  readonly checks: Readonly<Record<string, 'UP' | 'DOWN'>>;
}

export interface ReadinessResult {
  readonly readiness: Readiness;
  /** Error class name per failed check, for the log. */
  readonly failures: Readonly<Record<string, string>>;
}

/** Runs every check in parallel, each with its own timeout and breaker (AS-07); DOWN if any fails. */
export async function readiness(
  checks: readonly HealthCheck[],
  policies: ReadonlyMap<string, BreakerPolicy>,
): Promise<ReadinessResult> {
  const failures: Record<string, string> = {};
  const results = await Promise.all(
    checks.map(async (c): Promise<[string, 'UP' | 'DOWN']> => {
      const policy = policies.get(c.name);
      try {
        await (policy === undefined
          ? c.check(AbortSignal.timeout(2_000))
          : policy.execute((signal) => c.check(signal)));
        return [c.name, 'UP'];
      } catch (e) {
        failures[c.name] = e instanceof Error ? e.name : 'Error';
        return [c.name, 'DOWN'];
      }
    }),
  );
  return {
    readiness: { status: results.every(([, r]) => r === 'UP') ? 'UP' : 'DOWN', checks: Object.fromEntries(results) },
    failures,
  };
}

export function healthPolicies(checks: readonly HealthCheck[], timeoutMs: number): Map<string, BreakerPolicy> {
  // Breakers open after 3 straight failures and retry after 5 s: a probe every few seconds must not pile up timeouts.
  return new Map(
    checks.map((c) => [c.name, createBreakerPolicy({ timeoutMs, failuresToOpen: 3, halfOpenAfterMs: 5_000 })]),
  );
}

export function mongoCheck(client: MongoClient): HealthCheck {
  return {
    name: 'mongo',
    check: async () => {
      await client.db('admin').command({ ping: 1 });
    },
  };
}

/** Keycloak is ready when the realm JWKS (what token verification needs) answers. */
export function keycloakCheck(jwksUri: string): HealthCheck {
  return {
    name: 'keycloak',
    check: async (signal) => {
      const res = await fetch(jwksUri, { signal, headers: { accept: 'application/json' } });
      await res.body?.cancel();
      if (!res.ok) throw new Error(`JWKS answered ${res.status}`);
    },
  };
}
