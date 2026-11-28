import { Module, RequestMethod, type DynamicModule, type MiddlewareConsumer, type NestModule } from '@nestjs/common';
import { RUM_DEFAULTS, RUM_OPTIONS, type RumOptions } from './options';
import { RumRateLimit } from './rate-limit';
import { RumController } from './rum.controller';
import { RumService } from './rum.service';

/** RUM intake (FE-07, R23, T-B1-06): POST /api/rum → ECS log `mish.rum`. See README.md. */
@Module({})
export class RumModule implements NestModule {
  static register(options: RumOptions = {}): DynamicModule {
    return {
      module: RumModule,
      controllers: [RumController],
      providers: [{ provide: RUM_OPTIONS, useValue: { ...RUM_DEFAULTS, ...options } }, RumService, RumRateLimit],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RumRateLimit).forRoutes({ path: 'rum', method: RequestMethod.POST });
  }
}
