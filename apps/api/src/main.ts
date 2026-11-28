import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp, resolvePort } from './configure-app';

// Configuration validated by a schema (KD-05) and structured logs arrive with @mish/service-kit (#17, W4).
async function bootstrap(): Promise<void> {
  const app = configureApp(await NestFactory.create(AppModule));
  await app.listen(resolvePort(process.env));
}

void bootstrap();
