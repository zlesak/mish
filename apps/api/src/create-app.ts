import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { parseFlagConfig } from '@mish/flags';
import { loadConfig, type AppConfig, type ServiceKitOptions } from '@mish/service-kit';
import { AppModule } from './app.module';
import { configureApp } from './configure-app';

/**
 * Builds the app from the environment. The configuration is validated first (KD-05): a bad value throws ConfigError
 * (or FlagConfigError for FEATURE_FLAGS, R22) before anything starts. `kit` lets tests swap the JWKS, logger or health checks; production passes nothing.
 */
export async function createApp(
  env: Readonly<Record<string, string | undefined>>,
  kit: Omit<ServiceKitOptions, 'config'> = {},
): Promise<{ app: NestExpressApplication; config: AppConfig }> {
  const config = loadConfig(env);
  const flags = parseFlagConfig(env['FEATURE_FLAGS']);
  // abortOnError: false so a startup failure (matrix, unbound route) reaches main.ts and is logged as ECS, not printed.
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register({ config, ...kit }, flags), {
    bufferLogs: true,
    abortOnError: false,
  });
  return { app: configureApp(app), config };
}
