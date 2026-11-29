import { Module } from '@nestjs/common';
import { ChapterLoader } from './chapter.loader';
import { ChaptersController } from './chapters.controller';
import { ChaptersService } from './chapters.service';
import { ModelsModule } from '../models';
import { InterimOwnerDirectory, OwnerDirectory } from './ports';
import { ChaptersPublicApi, ChaptersPublicApiImpl } from './public-api';

// The `chapters` module (#25, ADR 0003, ADR 0005): chapters, their state, versions, access grants and events.
// Other modules use it only through index.ts (AR-03): ChaptersPublicApi.
@Module({
  // ModelsPublicApi (R25, #49): published models and areas for publishing and the chapter check.
  imports: [ModelsModule],
  controllers: [ChaptersController],
  providers: [
    ChaptersService,
    ChapterLoader,
    { provide: ChaptersPublicApi, useClass: ChaptersPublicApiImpl },
    // TODO(M2-9): the `users` module's known teachers (R32); the interim refuses everyone (OWNER_NOT_TEACHER).
    { provide: OwnerDirectory, useClass: InterimOwnerDirectory },
  ],
  exports: [ChaptersPublicApi],
})
export class ChaptersModule {}
