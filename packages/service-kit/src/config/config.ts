import { z } from 'zod';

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
  })
  .transform((c) => ({
    ...c,
    OIDC_JWKS_URI: c.OIDC_JWKS_URI ?? `${c.OIDC_ISSUER.replace(/\/$/, '')}/protocol/openid-connect/certs`,
  }));

export type AppConfig = z.output<typeof configSchema>;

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
