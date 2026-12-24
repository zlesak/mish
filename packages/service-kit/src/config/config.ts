import { z } from 'zod';
import { DEV_ANALYTICS_LEARNER_KEY } from '../learning/learner-key';
import { OUTBOX_DEAD_RETENTION_DAYS_DEFAULT, OUTBOX_DEAD_RETENTION_DAYS_MAX } from '../outbox/relay';

/**
 * Application configuration from the environment (KD-05, 12-factor). Validated once at startup: a wrong or missing
 * value stops the app with the variable's name instead of failing later at night. No secrets have defaults.
 */
const url = z.url({ protocol: /^https?$/ });

export const configSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('production'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3100),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    /** Name in ECS `service.name`. */
    SERVICE_NAME: z
      .string()
      .regex(/^[a-z0-9-]+$/)
      .default('mish-api'),
    /** `iss` the tokens must carry: the browser-facing realm URL, e.g. https://localhost:9443/auth/realms/mish. */
    OIDC_ISSUER: url,
    /** `aud` the tokens must carry (T-B5-02). */
    OIDC_AUDIENCE: z.string().min(1).default('mish-api'),
    /** JWKS fetched over the internal network (T-B5-02); defaults to the issuer's certs endpoint. */
    OIDC_JWKS_URI: url.optional(),
    /** Clock skew allowed on exp/nbf, seconds ("malá tolerance", T-B5-02). */
    OIDC_CLOCK_TOLERANCE_S: z.coerce.number().int().min(0).max(60).default(5),
    MONGO_URL: z.string().regex(/^mongodb(\+srv)?:\/\/.+/, 'must be a mongodb:// or mongodb+srv:// URL'),
    /** Timeout of every outbound call made by health checks and the JWKS fetch (AS-07), milliseconds. */
    OUTBOUND_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2_000),
    /**
     * How long a Mongo operation waits to find the server, milliseconds; unset = OUTBOUND_TIMEOUT_MS. Tests set it
     * generously (#497): a loaded runner must not fail a query on server selection, while their outbound calls (health
     * checks, JWKS) keep a short timeout. Readiness stays bounded by OUTBOUND_TIMEOUT_MS through its own policy.
     * A request in flight when the server stops answering waits about 20 s and then this long (the driver's repeat):
     * above 20 000 in production the gateway's 504 can come before the app's 503 (#723).
     */
    MONGO_SERVER_SELECTION_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).optional(),
    /**
     * Background work in this process: the outbox relay, the job worker and the recurring cleanup (AS-02, AS-03,
     * AS-06). `false` only for tooling and tests that must not consume jobs.
     */
    WORKERS_ENABLED: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    /** Connections of the worker's own Mongo pool, separate from request handling (bulkhead, AS-02). */
    QUEUE_POOL_SIZE: z.coerce.number().int().min(1).max(50).default(4),
    /** Jobs running at once in this process, all kinds together (each kind also has its own limit). */
    QUEUE_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(4),
    /** Concurrent jobs of model-processing (antivirus, textures): the heavy kind (T-B4-07). */
    QUEUE_MODEL_PROCESSING_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(1),
    QUEUE_POLL_MS: z.coerce.number().int().min(10).max(60_000).default(1_000),
    /**
     * On shutdown, running jobs get this long before they are aborted and requeued. Below docker's default stop timeout
     * (10 s) so the requeue happens before SIGKILL; a deployment with a longer stop_grace_period may raise it.
     */
    QUEUE_SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).max(300_000).default(7_000),
    OUTBOX_POLL_MS: z.coerce.number().int().min(10).max(60_000).default(500),
    /**
     * Days a dead-lettered outbox entry is kept after the dead-letter, then a TTL index deletes it (#317, T-AN-R10). At
     * least a week, so the operator sees the dead-letter line first; at most 395, the retention of the learning records
     * whose pseudonym `LearningEventRecorded` entries carry (R73). A change applies to existing entries on the next
     * start: the relay replaces the index (drop + create: the readWrite app user has no collMod). If that fails, it
     * logs a warning (`dead-ttl-index-failed`), the other indexes are still created, and until a later start succeeds
     * the index keeps the old limit or is missing (dead entries then wait longer; none is deleted early).
     */
    OUTBOX_DEAD_RETENTION_DAYS: z.coerce
      .number()
      .int()
      .min(7)
      .max(OUTBOX_DEAD_RETENTION_DAYS_MAX)
      .default(OUTBOX_DEAD_RETENTION_DAYS_DEFAULT),
    /** Interval of the recurring cleanup job (AS-06), seconds. */
    CLEANUP_INTERVAL_S: z.coerce
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 3600)
      .default(3600),
    /** Retry-After of a running operation's detail (polling interval when SSE is not used, OPS-005), seconds. */
    OPERATION_POLL_S: z.coerce.number().int().min(1).max(300).default(2),
    /** Open SSE streams per user; a new one closes the oldest (T-B1-05). */
    SSE_MAX_STREAMS_PER_USER: z.coerce.number().int().min(1).max(50).default(5),
    /** SSE comment line that keeps proxies from timing the stream out (T-B2-04), seconds. */
    SSE_HEARTBEAT_S: z.coerce.number().int().min(1).max(300).default(15),
    /**
     * HMAC key of the learner pseudonym in learning analytics (ADR 0008 R73, AN-001): required in production, at least
     * 32 characters (openssl rand -hex 32), never the development key nor a public example (`local-staging-only…`). Elsewhere the development key stands in.
     * Rotating it starts a new series of pseudonyms (runbook).
     */
    ANALYTICS_LEARNER_KEY: z.string().min(32).optional(),
    /** Origin of the activity IRIs in the xAPI export (R80, AN-9), e.g. https://mish.example.cz; unset = OIDC_ISSUER's origin. */
    ANALYTICS_EXPORT_ORIGIN: url.optional(),
  })
  .transform((c, ctx) => {
    if (c.NODE_ENV === 'production' && c.ANALYTICS_LEARNER_KEY === undefined) {
      ctx.addIssue({ code: 'custom', path: ['ANALYTICS_LEARNER_KEY'], message: 'required in production' });
      return z.NEVER;
    }
    if (c.NODE_ENV === 'production' && c.ANALYTICS_LEARNER_KEY === DEV_ANALYTICS_LEARNER_KEY) {
      ctx.addIssue({ code: 'custom', path: ['ANALYTICS_LEARNER_KEY'], message: 'the development key is not allowed' });
      return z.NEVER;
    }
    // Example values in the public repo (staging template style) would let anyone recompute the pseudonyms.
    if (c.NODE_ENV === 'production' && c.ANALYTICS_LEARNER_KEY?.includes('local-staging-only') === true) {
      ctx.addIssue({ code: 'custom', path: ['ANALYTICS_LEARNER_KEY'], message: 'a public example key is not allowed' });
      return z.NEVER;
    }
    return {
      ...c,
      OIDC_JWKS_URI: c.OIDC_JWKS_URI ?? `${c.OIDC_ISSUER.replace(/\/$/, '')}/protocol/openid-connect/certs`,
      ANALYTICS_LEARNER_KEY: c.ANALYTICS_LEARNER_KEY ?? DEV_ANALYTICS_LEARNER_KEY,
    };
  });

export type AppConfig = z.output<typeof configSchema>;

/** How long a Mongo operation waits to find the server: its own setting, else the outbound timeout (#497). */
export const mongoServerSelectionTimeoutMs = (config: AppConfig): number =>
  config.MONGO_SERVER_SELECTION_TIMEOUT_MS ?? config.OUTBOUND_TIMEOUT_MS;

export class ConfigError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Invalid configuration: ${issues.join('; ')}`);
    this.name = 'ConfigError';
  }
}

/** Validates the environment; throws ConfigError listing every bad variable (never its value: it may be a secret). */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (parsed.success) return parsed.data;
  throw new ConfigError(parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
}
