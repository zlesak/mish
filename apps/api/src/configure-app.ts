import type { INestApplication } from '@nestjs/common';
import { applyServiceKit } from '@mish/service-kit';
import { RUM_BODY_LIMIT } from './modules/rum';

/** Every route lives under /api: nginx (infra/) forwards the full /api/... path to the app unchanged. */
export const API_PREFIX = 'api';

/** App-wide settings shared by main.ts and the tests, so the tests exercise the same routes as production. */
export function configureApp<T extends INestApplication>(app: T): T {
  // The public RUM intake reads at most 8 kB from anyone (T-B1-06); everything else keeps the kit's default.
  applyServiceKit(app, { bodyLimits: { [`/${API_PREFIX}/rum`]: RUM_BODY_LIMIT } });
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  return app;
}
