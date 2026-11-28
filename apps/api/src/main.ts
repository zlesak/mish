import 'reflect-metadata';
import { FlagConfigError } from '@mish/flags';
import { ConfigError, createLogger } from '@mish/service-kit';
import { createApp } from './create-app';

async function bootstrap(): Promise<void> {
  const { app, config } = await createApp(process.env);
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
