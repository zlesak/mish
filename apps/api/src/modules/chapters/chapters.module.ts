import { Module } from '@nestjs/common';
import { ChapterLoader } from './chapter.loader';
import { ChaptersController } from './chapters.controller';
import { ChaptersService } from './chapters.service';
import { ModelsModule } from '../models';
import { UsersModule, UsersPublicApi } from '../users';
import { OwnerDirectory } from './ports';
import { ChaptersPublicApi, ChaptersPublicApiImpl } from './public-api';

// The `chapters` module (#25, ADR 0003, ADR 0005): chapters, their state, versions, access grants and events.
// Other modules use it only through index.ts (AR-03): ChaptersPublicApi.
// `ChapterTextSearch` (ports.ts, R26) is not provided here: the `search` module's global SearchIndexModule provides it,
// because `search` imports this module (one-way dependency).
@Module({
  // ModelsPublicApi (R25, #49): published models and areas for publishing and the chapter check.
  // UsersPublicApi (R32): known teachers for changeChapterOwner.
  imports: [ModelsModule, UsersModule],
  controllers: [ChaptersController],
  providers: [
    ChaptersService,
    ChapterLoader,
    { provide: ChaptersPublicApi, useClass: ChaptersPublicApiImpl },
    {
      provide: OwnerDirectory,
      inject: [UsersPublicApi],
      useFactory: (users: UsersPublicApi): OwnerDirectory => ({ isTeacher: (sub) => users.isTeacher(sub) }),
    },
  ],
  exports: [ChaptersPublicApi],
})
export class ChaptersModule {}
