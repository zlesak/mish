import { Module, type DynamicModule } from '@nestjs/common';
import { defaultFlagValues, type FlagValues } from '@mish/flags';
import { ServiceKitModule, type ServiceKitOptions } from '@mish/service-kit';
import { HealthController } from './health/health.controller';
import { AssessmentModule } from './modules/assessment';
import { ChaptersModule } from './modules/chapters';
import { CoursesModule } from './modules/courses';
import { DocsModule } from './modules/docs';
import { FlagsModule } from './modules/flags';
import { ModelsModule } from './modules/models';
import { OperationsModule } from './modules/operations';
import { PingModule } from './modules/ping';
import { QuizzesModule } from './modules/quizzes';
import { RumModule } from './modules/rum';
import { SearchModule } from './modules/search';
import { UsersModule } from './modules/users';
import { RELEASE_COMMIT } from './version/release-commit';

/** App root: the service kit (config, auth, matrix guard, logs, audit, health) once, then the modules. */
@Module({})
export class AppModule {
  static register(
    kit: ServiceKitOptions,
    release: { readonly commit: string },
    flags: FlagValues = defaultFlagValues(),
  ): DynamicModule {
    return {
      module: AppModule,
      imports: [
        ServiceKitModule.forRoot(kit),
        FlagsModule.forRoot(flags),
        PingModule,
        OperationsModule,
        ModelsModule,
        RumModule.register(),
        ChaptersModule,
        QuizzesModule,
        UsersModule,
        CoursesModule,
        SearchModule,
        DocsModule,
        AssessmentModule,
      ],
      controllers: [HealthController],
      providers: [{ provide: RELEASE_COMMIT, useValue: release.commit }],
    };
  }
}
