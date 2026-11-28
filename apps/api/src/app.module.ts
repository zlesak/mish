import { Module, type DynamicModule } from '@nestjs/common';
import { ServiceKitModule, type ServiceKitOptions } from '@mish/service-kit';
import { HealthController } from './health/health.controller';
import { OperationsModule } from './modules/operations';
import { PingModule } from './modules/ping';

/** App root: the service kit (config, auth, matrix guard, logs, audit, health) once, then the modules. */
@Module({})
export class AppModule {
  static register(kit: ServiceKitOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [ServiceKitModule.forRoot(kit), PingModule, OperationsModule],
      controllers: [HealthController],
    };
  }
}
