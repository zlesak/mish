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
