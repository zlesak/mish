import {
  Global,
  Inject,
  Injectable,
  Module,
  type DynamicModule,
  type INestApplication,
  type OnApplicationShutdown,
  type Provider,
} from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, DiscoveryModule } from '@nestjs/core';
import type { JWTVerifyGetKey } from 'jose';
import { MongoClient } from 'mongodb';
import { ASYNC_KIT_EXPORTS, asyncKitProviders } from '../async/async-kit';
import { AuditLog } from '../audit/audit';
import { remoteKeys } from '../auth/jwks';
import { bearerToken, TokenVerifier } from '../auth/token-verifier';
import type { Role } from '../auth/principal';
import { loadMatrix, type PermissionMatrix } from '../authz/matrix';
import { mongoServerSelectionTimeoutMs, type AppConfig } from '../config/config';
import {
  healthPolicies,
  keycloakCheck,
  mongoCheck,
  readiness,
  type HealthCheck,
  type Readiness,
} from '../health/health';
import { IdempotencyInterceptor, KIT_IDEMPOTENCY_OPTIONS, type IdempotencyOptions } from '../idempotency/idempotency';
import { requestContextMiddleware } from '../logging/http';
import { createLogger, type Logger } from '../logging/logger';
import type { AppError } from '../result/problem';
import { AuthGuard } from './auth.guard';
import { deferredJsonParser, gatedJsonParser, MalformedBodyInterceptor, named } from './body';
import { defaultHeadersMiddleware, disablePoweredBy } from './headers';
import { methodGate } from './method-gate';
import { NestLogger } from './nest-logger';
import { ProblemFilter } from './problem.filter';
import { RouteCheck } from './route-check';
import {
  KIT_AUDIT,
  KIT_CONFIG,
  KIT_HEALTH_CHECKS,
  KIT_LOGGER,
  KIT_MATRIX,
  KIT_MONGO,
  KIT_TOKEN_VERIFIER,
} from './tokens';

export interface ServiceKitOptions {
  readonly config: AppConfig;
  /** Default: the matrix shipped with the kit (docs/security/permissions.yaml). Tests pass a fixture. */
  readonly matrix?: PermissionMatrix;
  /** Default: ECS JSON to stdout at config.LOG_LEVEL. Tests pass one writing to a buffer. */
  readonly logger?: Logger;
  /** Default: the realm JWKS from config.OIDC_JWKS_URI (cached, timeout + breaker). Tests pass a local key set. */
  readonly keys?: JWTVerifyGetKey;
  /** Default: Mongo ping and Keycloak JWKS. */
  readonly healthChecks?: readonly HealthCheck[];
  /** Idempotency-Key waiting and locking (tests shorten them). */
  readonly idempotency?: IdempotencyOptions;
}

/**
 * Readiness of the app's dependencies (GET /api/health/ready). The probe is anonymous, so the result is cached for
 * READINESS_CACHE_MS and concurrent probes share one run: requests cannot drive a Mongo ping and a JWKS fetch each.
 */
export const READINESS_CACHE_MS = 2_000;

@Injectable()
export class HealthService {
  private readonly policies;
  private last: { at: number; value: Readiness } | undefined;
  private inflight: Promise<Readiness> | undefined;

  constructor(
    @Inject(KIT_HEALTH_CHECKS) private readonly checks: readonly HealthCheck[],
    @Inject(KIT_CONFIG) config: AppConfig,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {
    this.policies = healthPolicies(checks, config.OUTBOUND_TIMEOUT_MS);
  }

  readiness(): Promise<Readiness> {
    if (this.last !== undefined && Date.now() - this.last.at < READINESS_CACHE_MS)
      return Promise.resolve(this.last.value);
    this.inflight ??= readiness(this.checks, this.policies)
      .then(({ readiness: value, failures }) => {
        for (const [name, error] of Object.entries(failures)) {
          this.logger.warn(
            { 'event.dataset': 'mish.health', 'mish.check': name, 'error.type': error },
            'readiness check failed',
          );
        }
        this.last = { at: Date.now(), value };
        return value;
      })
      .finally(() => (this.inflight = undefined));
    return this.inflight;
  }
}

@Injectable()
class MongoLifecycle implements OnApplicationShutdown {
  constructor(@Inject(KIT_MONGO) private readonly client: MongoClient) {}

  async onApplicationShutdown(): Promise<void> {
    await this.client.close();
  }
}

/**
 * The kit as one global Nest module: config, ECS logger, audit, JWT verification, the matrix guard (APP_GUARD), the
 * problem filter (APP_FILTER), startup route check, readiness, Idempotency-Key, and the async core: outbox publisher and
 * relay, job queue and worker, recurring cleanup (W7). Import it once in the app root:
 * `ServiceKitModule.forRoot({ config: loadConfig(process.env) })`, then call `applyServiceKit(app)`.
 */
@Global()
@Module({})
export class ServiceKitModule {
  static forRoot(options: ServiceKitOptions): DynamicModule {
    const { config } = options;
    const logger = options.logger ?? createLogger({ level: config.LOG_LEVEL, serviceName: config.SERVICE_NAME });
    const providers: Provider[] = [
      { provide: KIT_CONFIG, useValue: config },
      { provide: KIT_LOGGER, useValue: logger },
      { provide: KIT_MATRIX, useFactory: () => options.matrix ?? loadMatrix() },
      { provide: KIT_AUDIT, useValue: new AuditLog(logger) },
      {
        provide: KIT_TOKEN_VERIFIER,
        useFactory: () =>
          new TokenVerifier({
            issuer: config.OIDC_ISSUER,
            audience: config.OIDC_AUDIENCE,
            clockToleranceSeconds: config.OIDC_CLOCK_TOLERANCE_S,
            keys: options.keys ?? remoteKeys({ jwksUri: config.OIDC_JWKS_URI, timeoutMs: config.OUTBOUND_TIMEOUT_MS }),
          }),
      },
      {
        provide: KIT_MONGO,
        // The driver connects lazily on first use. The app's own start still needs Mongo (main.ts runs migrations).
        // The two other limits end a request on a server that stops answering before the gateway does (60 s, #723):
        // the monitor gives up on it after connectTimeoutMS and more, and breaks what is in flight; a single command
        // on a server that still answers the monitor ends after socketTimeoutMS, plus the driver's repeat. Neither bounds a whole upload stream.
        useFactory: () =>
          new MongoClient(config.MONGO_URL, {
            serverSelectionTimeoutMS: mongoServerSelectionTimeoutMs(config),
            connectTimeoutMS: 10_000,
            socketTimeoutMS: 25_000,
          }),
      },
      {
        provide: KIT_HEALTH_CHECKS,
        inject: [KIT_MONGO],
        useFactory: (mongo: MongoClient) =>
          options.healthChecks ?? [mongoCheck(mongo), keycloakCheck(config.OIDC_JWKS_URI)],
      },
      MongoLifecycle,
      HealthService,
      RouteCheck,
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: APP_FILTER, useClass: ProblemFilter },
      { provide: APP_INTERCEPTOR, useClass: MalformedBodyInterceptor },
      // After the malformed-body backstop: a key is reserved only for a request that parsed (OPS-006).
      { provide: KIT_IDEMPOTENCY_OPTIONS, useValue: options.idempotency ?? {} },
      { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
      ...asyncKitProviders(config),
    ];
    return {
      module: ServiceKitModule,
      imports: [DiscoveryModule],
      providers,
      exports: [KIT_CONFIG, KIT_LOGGER, KIT_MATRIX, KIT_AUDIT, KIT_MONGO, HealthService, ...ASYNC_KIT_EXPORTS],
    };
  }
}

/** HTTP wiring that has to happen on the app instance before init: ECS logger for Nest, request context first. */
export interface ApplyServiceKitOptions {
  /**
   * JSON body limits for some paths (full path as requested, global prefix included; a prefix covers the paths below).
   * - A string: the limit for anyone, e.g. a public route that must not read 100 kB from anyone (T-B1-06: RUM ≤ 8 kB).
   *   A body over the limit gets 413 before the default parser. Use it only to make a limit *smaller*.
   * - `{ limit, roles }`: a *larger* limit only for a caller with a verified token and one of `roles` (T-B7-04: chapter
   *   documents of 16 MiB for teachers). Anyone else keeps the default limit, and a larger body of theirs is not read
   *   at all; the guard then answers 401/403 as usual (gatedJsonParser).
   */
  readonly bodyLimits?: Readonly<Record<string, string | GatedBodyLimit>>;
}

export interface GatedBodyLimit {
  readonly limit: string;
  readonly roles: readonly Role[];
  /**
   * The problem (status 413) for an admitted caller's body over `limit`, when the path has a more telling one than
   * the generic "Payload too large" (createChapter/updateChapter: CHAPTER_TOO_LARGE, #234). Must be a 413 code.
   */
  readonly tooLarge?: AppError;
}

export function applyServiceKit<T extends INestApplication>(app: T, options: ApplyServiceKitOptions = {}): T {
  const logger = app.get<Logger>(KIT_LOGGER);
  app.useLogger(new NestLogger(logger));
  // Before any middleware that may answer itself (a body over the limit): every answer gets the defaults (#367).
  disablePoweredBy(app);
  app.use(defaultHeadersMiddleware());
  app.use(requestContextMiddleware(logger));
  const verifier = app.get<TokenVerifier>(KIT_TOKEN_VERIFIER);
  // checkOrder `method` (#368): 401, then 405 with Allow for a known path without the method; before any body is read.
  app.use(methodGate(app.getHttpAdapter().getInstance(), verifier, logger));
  // A path's own parser runs first; once it has read the body, the default parser below skips it.
  for (const [path, limit] of Object.entries(options.bodyLimits ?? {})) {
    if (typeof limit === 'string') {
      app.use(path, deferredJsonParser(limit));
      continue;
    }
    app.use(
      path,
      gatedJsonParser(
        limit.limit,
        async (req) => {
          const verified = await verifier.verify(bearerToken(req.headers.authorization));
          return verified.ok && limit.roles.some((role) => verified.value.roles.has(role));
        },
        limit.tooLarge,
      ),
    );
  }
  // In place of Nest's body parsers (Nest skips a parser whose name is already there): malformed JSON must not be
  // answered before authentication (AUTH-021), and a form body is never parsed at all (#368: no contract operation
  // takes application/x-www-form-urlencoded; a JSON operation answers 415 to it in the guard).
  app.use(named('jsonParser', deferredJsonParser()));
  app.use(named('urlencodedParser', (_req: unknown, _res: unknown, next: () => void) => next()));
  return app;
}
