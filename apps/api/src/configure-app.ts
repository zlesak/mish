import type { INestApplication } from '@nestjs/common';
import { applyServiceKit } from '@mish/service-kit';
import express, { type Express } from 'express';
import { RUM_BODY_LIMIT } from './modules/rum';

/** Every route lives under /api: nginx (infra/) forwards the full /api/... path to the app unchanged. */
export const API_PREFIX = 'api';

/**
 * nginx is the only hop in front of the app and *sets* X-Forwarded-For to the peer it saw (infra/nginx/snippets/
 * proxy.conf). Trusting exactly one hop makes req.ip that address; trusting more (or `true`) would let a client pick
 * its own address by sending X-Forwarded-For (threat model T-B2-02).
 */
export const TRUSTED_PROXY_HOPS = 1;

/**
 * The Express instance under Nest. Settings that shape the router must be set before Nest touches it (Express creates
 * its router lazily, with the options of that moment), so they live here and not in configureApp.
 * - case-sensitive routing: Express matches paths case-insensitively by default, nginx case-sensitively, so
 *   /api/Health/ready would slip past the gateway's /api/health/* block to the probe (DEVCR-V4 M1). One spelling per
 *   route, as in docs/api.
 * - strict routing: likewise /api/rum/ is not /api/rum, so a trailing slash cannot step around a gateway location
 *   that names the exact path (DEVCR-V4 r2-m3). No path in docs/api ends with a slash.
 */
export function createExpress(): Express {
  const instance = express();
  instance.set('case sensitive routing', true);
  instance.set('strict routing', true);
  instance.set('trust proxy', TRUSTED_PROXY_HOPS);
  return instance;
}

/** App-wide settings shared by main.ts and the tests, so the tests exercise the same routes as production. */
export function configureApp<T extends INestApplication>(app: T): T {
  // The public RUM intake reads at most 8 kB from anyone (T-B1-06); everything else keeps the kit's default.
  applyServiceKit(app, { bodyLimits: { [`/${API_PREFIX}/rum`]: RUM_BODY_LIMIT } });
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  return app;
}
