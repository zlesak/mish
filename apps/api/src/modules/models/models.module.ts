import { Module } from '@nestjs/common';
import { ClamdScanner, type VirusScanner } from '@mish/service-kit';
import { OperationsModule } from '../operations';
import { ModelsCleanup } from './cleanup';
import { ModelLoader } from './model.loader';
import { ModelsController } from './models.controller';
import { ModelsService } from './models.service';
import {
  MODELS_OPTIONS,
  modelsOptionsSchema,
  NoOwnerDirectory,
  OwnerDirectory,
  VIRUS_SCANNER,
  type ModelsOptions,
} from './options';
import { ModelsPublicApi } from './public-api';
import { ModelsPublicApiImpl } from './public-api.impl';
import { UploadsService } from './uploads.service';
import { UsageConsumer } from './usage.consumer';

/**
 * The `models` module (ADR 0001, ADR 0005 R27/R30/R31): models, their files and the usage projection. Other modules use
 * only `ModelsPublicApi` (index.ts, AR-03). Options come from the environment (validated at startup, KD-05); tests
 * override MODELS_OPTIONS, VIRUS_SCANNER and OwnerDirectory.
 */
@Module({
  imports: [OperationsModule],
  controllers: [ModelsController],
  providers: [
    { provide: MODELS_OPTIONS, useFactory: (): ModelsOptions => modelsOptionsSchema.parse(process.env) },
    {
      provide: VIRUS_SCANNER,
      inject: [MODELS_OPTIONS],
      useFactory: (o: ModelsOptions): VirusScanner =>
        new ClamdScanner({ host: o.CLAMD_HOST, port: o.CLAMD_PORT, timeoutMs: o.CLAMD_TIMEOUT_MS }),
    },
    { provide: OwnerDirectory, useClass: NoOwnerDirectory },
    ModelsService,
    UploadsService,
    ModelLoader,
    UsageConsumer,
    ModelsCleanup,
    { provide: ModelsPublicApi, useClass: ModelsPublicApiImpl },
  ],
  exports: [ModelsPublicApi],
})
export class ModelsModule {}
