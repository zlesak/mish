import type { INestApplication } from '@nestjs/common';

/** Every route lives under /api: nginx (infra/) forwards the full /api/... path to the app unchanged. */
export const API_PREFIX = 'api';

/** App-wide settings shared by main.ts and the tests, so the tests exercise the same routes as production. */
export function configureApp<T extends INestApplication>(app: T): T {
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  return app;
}

/**
 * Port 3000 belongs to the shell dev server (the Keycloak realm trusts http://localhost:3000/* for it), which
 * proxies /api to the API here. Full config validation (KD-05) comes with @mish/service-kit (#17, W4).
 */
export const DEFAULT_PORT = 3100;

export function resolvePort(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env['PORT'];
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT must be a port number, got "${raw}"`);
  return port;
}
