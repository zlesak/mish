import { Module } from '@nestjs/common';
import { ClamdScanner, type VirusScanner } from '@mish/service-kit';
import { ChapterAccessSources } from './access-sources';
import { ChapterListing } from './chapter-listing';
import { ChapterLoader } from './chapter.loader';
import { PublicSampleController, PublicSampleMarkController } from './sample/sample.controller';
import { PublicSampleService } from './sample/sample.service';
import { ChapterCollaboratorsController } from './collaborators.controller';
import { IMAGE_PROVIDERS, ImagesController } from './images';
import { ChapterLinkReach } from './link-reach';
import { LinkReachController } from './link-reach.controller';
import { ChaptersController } from './chapters.controller';
import { ChaptersService } from './chapters.service';
import { ModelsModule } from '../models';
import { OperationsModule } from '../operations';
import { ImportCleanup } from './import/cleanup';
import { MoodleImportController } from './import/import.controller';
import { ImportGateLoader } from './import/import-gate.loader';
import { MoodleImportService } from './import/import.service';
import { IMPORT_OPTIONS, IMPORT_VIRUS_SCANNER, importOptionsSchema, type ImportOptions } from './import/options';
import { UsersModule, UsersPublicApi } from '../users';
import { CoursesModule, CoursesPublicApi } from '../courses';
import { CourseChaptersModule } from './course-chapters';
import { CourseGrantsConsumer } from './course-grants.consumer';
import { ChapterIssuesConsumer } from './chapter-issues.consumer';
import { GroupDeletedConsumer } from './group-deleted.consumer';
import { GroupDirectory, OwnerDirectory } from './ports';
import { ChaptersPublicApi, ChaptersPublicApiImpl } from './public-api';
import { ChapterOutlineSource, ChapterOutlineSourceImpl } from './outline-source';
import { ReadingController } from './reading/reading.controller';
import { ReadingLoader } from './reading/reading.loader';
import { ReadingService } from './reading/reading.service';
import { ReadingSummarySource, ReadingSummarySourceImpl } from './reading/summary';
import { ChapterVersionsController } from './versions/versions.controller';
import { ChapterUseSource, ChapterUseSourceImpl } from './use-source';

// The `chapters` module (#25, ADR 0003, ADR 0005): chapters, their state, versions, access grants and events.
// Other modules use it only through index.ts (AR-03): ChaptersPublicApi.
// `ChapterTextSearch` (ports.ts, R26) is not provided here: the `search` module's global SearchIndexModule provides it,
// because `search` imports this module (one-way dependency).
@Module({
  // ModelsPublicApi (R25, #49): published models and areas for publishing and the chapter check.
  // UsersPublicApi (R32): known teachers for changeChapterOwner; display names of user grants (#234).
  // OperationsModule: the Moodle import runs as the operation `chapter-import-moodle` (M2-11).
  // CoursesPublicApi (ADR 0007 R60): group membership for access grants to a group (CRS-016), and GroupDeleted;
  // course events (ADR 0009 R85, PV-3) arrive through the outbox (CourseGrantsConsumer), never by a call to `courses`.
  // CourseChaptersModule (global, PV-3): provides the `courses` port CourseChapterDirectory wherever `chapters` is.
  imports: [ModelsModule, UsersModule, OperationsModule, CoursesModule, CourseChaptersModule],
  // ImagesController and ReadingController first: their static paths (/chapters/images, R58, V11-5;
  // /chapters/reading-progress, R56, V11-4; /chapters/link-reach, CH-070) must not be taken for /chapters/:chapterId.
  // ChapterVersionsController (PV-13): the version history under /chapters/:chapterId/versions.
  // ChapterCollaboratorsController (ADR 0010, #393): /chapters/:chapterId/collaborators.
  controllers: [
    ImagesController,
    ReadingController,
    LinkReachController,
    ChaptersController,
    PublicSampleController,
    PublicSampleMarkController,
    ChapterVersionsController,
    ChapterCollaboratorsController,
    MoodleImportController,
  ],
  providers: [
    { provide: ChapterUseSource, useClass: ChapterUseSourceImpl },
    ChaptersService,
    ChapterListing,
    ChapterAccessSources,
    PublicSampleService,
    ChapterLinkReach,
    // Moodle import (M2-11, #115): its own settings and clamd client (no reach into `models`, AR-03).
    { provide: IMPORT_OPTIONS, useFactory: (): ImportOptions => importOptionsSchema.parse(process.env) },
    {
      provide: IMPORT_VIRUS_SCANNER,
      inject: [IMPORT_OPTIONS],
      useFactory: (o: ImportOptions): VirusScanner =>
        new ClamdScanner({ host: o.CLAMD_HOST, port: o.CLAMD_PORT, timeoutMs: o.CLAMD_TIMEOUT_MS }),
    },
    MoodleImportService,
    ImportGateLoader,
    ImportCleanup,
    ChapterLoader,
    ...IMAGE_PROVIDERS,
    ReadingService,
    ReadingLoader,
    { provide: ChaptersPublicApi, useClass: ChaptersPublicApiImpl },
    { provide: ChapterOutlineSource, useClass: ChapterOutlineSourceImpl },
    { provide: ReadingSummarySource, useClass: ReadingSummarySourceImpl },
    {
      provide: OwnerDirectory,
      inject: [UsersPublicApi],
      useFactory: (users: UsersPublicApi): OwnerDirectory => ({
        isTeacher: (sub) => users.isTeacher(sub),
        displayNames: (ids) => users.displayNames(ids),
        profiles: async (ids) =>
          new Map([...(await users.profiles(ids))].map(([id, p]) => [id, { name: p.name, login: p.login }])),
      }),
    },
    {
      provide: GroupDirectory,
      inject: [CoursesPublicApi],
      useFactory: (courses: CoursesPublicApi): GroupDirectory => ({
        groupIdsOf: (sub) => courses.groupIdsOf(sub),
        grantableGroup: (principal, groupId) => courses.grantableGroup(principal, groupId),
        grantedGroups: (ids) => courses.grantedGroups(ids),
        visibleGroupIds: (principal, ids) => courses.visibleGroupIds(principal, ids),
        countLosing: (targets) => courses.countLosing(targets),
        courseNames: (ids) => courses.courseNames(ids),
      }),
    },
    GroupDeletedConsumer,
    // PV-3: course events → the course projection and the inherited grants of the course's chapters (CRS-005).
    CourseGrantsConsumer,
    // PV-8: model events → the stored issueCount of the chapters over the model (CH-039).
    ChapterIssuesConsumer,
  ],
  exports: [ChaptersPublicApi, ChapterAccessSources, ChapterOutlineSource, ReadingSummarySource, ChapterUseSource],
})
export class ChaptersModule {}
