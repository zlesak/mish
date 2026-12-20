// Test helpers for modules using the kit (@mish/service-kit/testing): a local issuer with its own keys, a valid
// config and a logger that captures its JSON lines. No live Keycloak or Mongo needed.
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  SignJWT,
  type JWK,
  type JWTPayload,
  type JWTVerifyGetKey,
} from 'jose';
import type { Role } from '../auth/principal';
import { loadConfig, type AppConfig } from '../config/config';
import { createLogger, type Logger } from '../logging/logger';
import { kitState, type OperationMetadata } from '../nest/decorators';
import type { Request } from 'express';

export const TEST_ISSUER = 'https://localhost:9443/auth/realms/mish';
export const TEST_AUDIENCE = 'mish-api';

export function testConfig(overrides: Readonly<Record<string, string>> = {}): AppConfig {
  return loadConfig({
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    OIDC_ISSUER: TEST_ISSUER,
    OIDC_JWKS_URI: 'http://127.0.0.1:9/realms/mish/protocol/openid-connect/certs',
    MONGO_URL: 'mongodb://127.0.0.1:9/mish',
    OUTBOUND_TIMEOUT_MS: '300',
    // #497: with a real Mongo (the caller's MONGO_URL), server selection gets its own generous timeout; the 300 ms above
    // failed queries on a loaded runner. Without one (nothing on the default port) it stays short, so a test that needs
    // no database does not wait for it.
    ...(overrides['MONGO_URL'] === undefined ? {} : { MONGO_SERVER_SELECTION_TIMEOUT_MS: String(ciMs(10_000)) }),
    ...overrides,
  });
}

export interface TokenOptions {
  readonly sub?: string;
  readonly roles?: readonly (Role | string)[];
  readonly issuer?: string;
  readonly audience?: string;
  /** Seconds from now; negative = already expired. */
  readonly expiresIn?: number;
  readonly notBefore?: number;
  readonly claims?: JWTPayload;
  /** Leave out the exp claim (a token that never expires must be rejected). */
  readonly withoutExp?: boolean;
}

export interface TestIssuer {
  /** Pass as ServiceKitOptions.keys. */
  readonly keys: JWTVerifyGetKey;
  readonly jwks: { keys: JWK[] };
  /** A token signed by the realm key. */
  token(options?: TokenOptions): Promise<string>;
  /** Same claims, signed by a key the realm does not publish under the realm's kid (forged signature). */
  forgedToken(options?: TokenOptions): Promise<string>;
}

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

async function sign(key: PrivateKey, kid: string, o: TokenOptions): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = new SignJWT({ realm_access: { roles: [...(o.roles ?? ['student'])] }, ...o.claims })
    .setProtectedHeader({ alg: 'RS256', kid, typ: 'JWT' })
    .setSubject(o.sub ?? 'bart-sub')
    .setIssuer(o.issuer ?? TEST_ISSUER)
    .setAudience(o.audience ?? TEST_AUDIENCE)
    .setIssuedAt(now);
  if (o.withoutExp !== true) jwt.setExpirationTime(now + (o.expiresIn ?? 300));
  if (o.notBefore !== undefined) jwt.setNotBefore(now + o.notBefore);
  return jwt.sign(key);
}

export async function createTestIssuer(options: { readonly kid?: string } = {}): Promise<TestIssuer> {
  const realm = await generateKeyPair('RS256', { extractable: true });
  const foreign = await generateKeyPair('RS256', { extractable: true });
  const kid = options.kid ?? 'test-realm-key';
  const jwk = { ...(await exportJWK(realm.publicKey)), kid, alg: 'RS256', use: 'sig' };
  const jwks = { keys: [jwk] };
  return {
    keys: createLocalJWKSet(jwks),
    jwks,
    token: (o = {}) => sign(realm.privateKey, kid, o),
    forgedToken: (o = {}) => sign(foreign.privateKey, kid, o),
  };
}

export interface CapturedLogger {
  readonly logger: Logger;
  /** Raw output, exactly as it would reach stdout. */
  raw(): string;
  /** Every line parsed as JSON (throws if one is not). */
  lines(): Record<string, unknown>[];
}

export function captureLogger(level = 'info'): CapturedLogger {
  const chunks: string[] = [];
  const logger = createLogger({
    level,
    serviceName: 'mish-api',
    destination: { write: (s: string) => void chunks.push(s) },
  });
  const raw = () => chunks.join('');
  return {
    logger,
    raw,
    lines: () =>
      raw()
        .split('\n')
        .filter((l) => l !== '')
        .map((l) => JSON.parse(l) as Record<string, unknown>),
  };
}

/**
 * CI slowdown factor for absolute wall-clock bounds in tests (TS-08): GitHub runners ran hostile-input tests 1.2-3x
 * slower than a developer machine (3346 ms against a 3000 ms bound). A bound still has to be far below the
 * quadratic / hang behaviour it guards (those take tens of seconds to minutes), the factor only absorbs the machine.
 */
export const CI_FACTOR = process.env['CI'] ? 3 : 1;

/** An absolute bound or timeout in ms, scaled by CI_FACTOR. */
export const ciMs = (ms: number): number => ms * CI_FACTOR;

export {
  cpuMsOf,
  describeScaling,
  MAX_GROWTH_4N,
  MIN_BATCH_MS,
  measureScaling,
  threadCpuMs,
  type Scaling,
} from './scaling';

/**
 * Tests of a ResourceLoader called directly (without the guard): what the guard would have set as the route's
 * `@Operation` before calling it (`currentOperation`).
 */
export function setCurrentOperation(request: Request, operation: OperationMetadata): void {
  kitState(request).operation = operation;
}
