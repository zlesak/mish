import type { INestApplication } from '@nestjs/common';
import { applyServiceKit } from '@mish/service-kit';

/** Every route lives under /api: nginx (infra/) forwards the full /api/... path to the app unchanged. */
export const API_PREFIX = 'api';

/** App-wide settings shared by main.ts and the tests, so the tests exercise the same routes as production. */
export function configureApp<T extends INestApplication>(app: T): T {
  applyServiceKit(app);
  app.setGlobalPrefix(API_PREFIX);
  app.enableShutdownHooks();
  return app;
}
