import { Module } from '@nestjs/common';
import { ClamdScanner, type VirusScanner } from '@mish/service-kit';
import { ChapterLoader } from './chapter.loader';
import { ChaptersController } from './chapters.controller';
import { ChaptersService } from './chapters.service';
import { ModelsModule } from '../models';
import { OperationsModule } from '../operations';
import { ImportCleanup } from './import/cleanup';
import { MoodleImportController } from './import/import.controller';
import { MoodleImportService } from './import/import.service';
import { IMPORT_OPTIONS, IMPORT_VIRUS_SCANNER, importOptionsSchema, type ImportOptions } from './import/options';
import { UsersModule, UsersPublicApi } from '../users';
import { OwnerDirectory } from './ports';
import { ChaptersPublicApi, ChaptersPublicApiImpl } from './public-api';
import { ReadingController } from './reading/reading.controller';
import { ReadingLoader } from './reading/reading.loader';
import { ReadingService } from './reading/reading.service';

// The `chapters` module (#25, ADR 0003, ADR 0005): chapters, their state, versions, access grants and events.
// Other modules use it only through index.ts (AR-03): ChaptersPublicApi.
// `ChapterTextSearch` (ports.ts, R26) is not provided here: the `search` module's global SearchIndexModule provides it,
// because `search` imports this module (one-way dependency).
@Module({
  // ModelsPublicApi (R25, #49): published models and areas for publishing and the chapter check.
  // UsersPublicApi (R32): known teachers for changeChapterOwner.
  // OperationsModule: the Moodle import runs as the operation `chapter-import-moodle` (M2-11).
  imports: [ModelsModule, UsersModule, OperationsModule],
  // ReadingController first: `GET /chapters/reading-progress` must not be taken for `GET /chapters/:chapterId` (V11-4, R56).
  controllers: [ReadingController, ChaptersController, MoodleImportController],
  providers: [
    ChaptersService,
    // Moodle import (M2-11, #115): its own settings and clamd client (no reach into `models`, AR-03).
    { provide: IMPORT_OPTIONS, useFactory: (): ImportOptions => importOptionsSchema.parse(process.env) },
    {
      provide: IMPORT_VIRUS_SCANNER,
      inject: [IMPORT_OPTIONS],
      useFactory: (o: ImportOptions): VirusScanner =>
        new ClamdScanner({ host: o.CLAMD_HOST, port: o.CLAMD_PORT, timeoutMs: o.CLAMD_TIMEOUT_MS }),
    },
    MoodleImportService,
    ImportCleanup,
    ChapterLoader,
    ReadingService,
    ReadingLoader,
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
