import { Global, Module, type DynamicModule } from '@nestjs/common';
import { createServerFlags } from '@mish/flags/server';
import type { FlagValues } from '@mish/flags';
import { KIT_LOGGER, type Logger } from '@mish/service-kit';
import { FlagsController } from './flags.controller';
import { FlagGuard } from './flag.guard';
import { FEATURE_FLAGS } from './tokens';

/**
 * Feature flags (D4, R22): the OpenFeature server client over the values from FEATURE_FLAGS (validated before Nest
 * starts, in createApp), the backend guard @RequireFlag and GET /api/flags for the web. Global, so every module can
 * use @RequireFlag without importing this one.
 */
@Global()
@Module({})
export class FlagsModule {
  static forRoot(values: FlagValues): DynamicModule {
    return {
      module: FlagsModule,
      controllers: [FlagsController],
      providers: [
        {
          provide: FEATURE_FLAGS,
          inject: [KIT_LOGGER],
          useFactory: (logger: Logger) => createServerFlags(values, logger),
        },
        FlagGuard,
      ],
      exports: [FEATURE_FLAGS, FlagGuard],
    };
  }
}
