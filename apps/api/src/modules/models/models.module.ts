import { Module } from '@nestjs/common';
import { ClamdScanner, type VirusScanner } from '@mish/service-kit';
import { OperationsModule } from '../operations';
import { ModelsCleanup, PreviousTreesCleanup } from './cleanup';
import { ModelFileAccess } from './model-file-access';
import { PublicModels, PublicModelsImpl } from './public-models';
import { ModelImpactPreview } from './model-impact-preview';
import { ModelLoader } from './model.loader';
import { ModelsController } from './models.controller';
import { ModelProcessor } from './model-processor';
import { ModelsService } from './models.service';
import { MODELS_OPTIONS, modelsOptionsSchema, OwnerDirectory, VIRUS_SCANNER, type ModelsOptions } from './options';
import { ModelConversion } from './processing/convert/conversion';
import { ModelAreaNames, ModelAreaNamesImpl } from './area-names';
import { ModelOwnerSource, ModelOwnerSourceImpl } from './owner-source';
import { ModelsPublicApi } from './public-api';
import { ModelsPublicApiImpl } from './public-api.impl';
import { PicturesService } from './pictures/pictures.service';
import { UploadReservations } from './upload-reservations';
import { UploadsService } from './uploads.service';
import { UsersModule, UsersPublicApi } from '../users';
import { UsageConsumer } from './usage.consumer';
import { ModelUseSource, ModelUseSourceImpl } from './use-source';

/**
 * The `models` module (ADR 0001, ADR 0005 R27/R30/R31): models, their files and the usage projection. Other modules use
 * only `ModelsPublicApi` (index.ts, AR-03). Options come from the environment (validated at startup, KD-05); tests
 * override MODELS_OPTIONS, VIRUS_SCANNER and OwnerDirectory.
 */
@Module({
  imports: [OperationsModule, UsersModule],
  controllers: [ModelsController],
  providers: [
    { provide: ModelUseSource, useClass: ModelUseSourceImpl },
    { provide: MODELS_OPTIONS, useFactory: (): ModelsOptions => modelsOptionsSchema.parse(process.env) },
    {
      provide: VIRUS_SCANNER,
      inject: [MODELS_OPTIONS],
      useFactory: (o: ModelsOptions): VirusScanner =>
        new ClamdScanner({ host: o.CLAMD_HOST, port: o.CLAMD_PORT, timeoutMs: o.CLAMD_TIMEOUT_MS }),
    },
    {
      // R32: known teachers from the `users` module.
      provide: OwnerDirectory,
      inject: [UsersPublicApi],
      useFactory: (users: UsersPublicApi): OwnerDirectory => ({ isTeacher: (sub) => users.isTeacher(sub) }),
    },
    ModelsService,
    UploadReservations,
    ModelImpactPreview,
    ModelFileAccess,
    { provide: PublicModels, useClass: PublicModelsImpl },
    ModelProcessor,
    ModelConversion,
    UploadsService,
    PicturesService,
    ModelLoader,
    UsageConsumer,
    ModelsCleanup,
    PreviousTreesCleanup,
    { provide: ModelsPublicApi, useClass: ModelsPublicApiImpl },
    { provide: ModelAreaNames, useClass: ModelAreaNamesImpl },
    { provide: ModelOwnerSource, useClass: ModelOwnerSourceImpl },
  ],
  exports: [ModelsPublicApi, ModelAreaNames, ModelOwnerSource, ModelUseSource, PublicModels],
})
export class ModelsModule {}
