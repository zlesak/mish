import 'reflect-metadata';
import { FlagConfigError } from '@mish/flags';
import { ConfigError, createLogger } from '@mish/service-kit';
import { createApp } from './create-app';
import { runMigrations } from './migrations/run-migrations';

async function bootstrap(): Promise<void> {
  const { app, config } = await createApp(process.env);
  // Index and data migrations before the app takes traffic (W11): a failure stops the start, the deploy's health wait
  // fails and the previous release keeps serving (docs/runbooks/deploy.md).
  const logger = createLogger({ level: config.LOG_LEVEL, serviceName: config.SERVICE_NAME });
  const applied = await runMigrations({
    url: config.MONGO_URL,
    log: (message, fields) => logger.warn({ 'event.dataset': 'mish.migrations', ...fields }, message),
  });
  logger.info(
    { 'event.action': 'migrations-applied', 'event.dataset': 'mish.migrations', migrations: applied },
    applied.length === 0 ? 'migrations: nothing pending' : `migrations: applied ${applied.length}`,
  );
  await app.listen(config.PORT);
}

bootstrap().catch((error: unknown) => {
  // The app's logger needs a valid config; a refused start still logs one ECS line, then exits non-zero.
  const logger = createLogger({ level: 'info', serviceName: 'mish-api' });
  logger.fatal(
    { error, 'event.reason': error instanceof ConfigError || error instanceof FlagConfigError ? 'config' : 'startup' },
    'not starting',
  );
  process.exit(1);
});
