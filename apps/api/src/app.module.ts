import { Module, type DynamicModule } from '@nestjs/common';
import { defaultFlagValues, type FlagValues } from '@mish/flags';
import { ServiceKitModule, type ServiceKitOptions } from '@mish/service-kit';
import { HealthController } from './health/health.controller';
import {
  AnalyticsMeModule,
  AnalyticsModule,
  AnalyticsTeacherModule,
  LearningExportModule,
  LearningIngestModule,
  UseSummaryModule,
} from './modules/analytics';
import { AssessmentModule } from './modules/assessment';
import { ChaptersModule, ModelChapterAreaLinksModule } from './modules/chapters';
import { CoursesModule } from './modules/courses';
import { DocsModule } from './modules/docs';
import { FlagsModule } from './modules/flags';
import { ModelsModule } from './modules/models';
import { OperationsModule } from './modules/operations';
import { PersonAccessModule } from './modules/person-access';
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
        // Global provider of the `models` port of the impact preview (MOD-019, V11-9): chapters → models stays one-way.
        ModelChapterAreaLinksModule,
        QuizzesModule,
        UsersModule,
        PersonAccessModule,
        CoursesModule,
        SearchModule,
        DocsModule,
        AssessmentModule,
        AnalyticsModule,
        LearningIngestModule,
        AnalyticsTeacherModule,
        AnalyticsMeModule,
        LearningExportModule,
        UseSummaryModule,
      ],
      controllers: [HealthController],
      providers: [{ provide: RELEASE_COMMIT, useValue: release.commit }],
    };
  }
}
