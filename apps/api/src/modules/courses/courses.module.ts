import { Module } from '@nestjs/common';
import { UsersModule } from '../users';
import { CourseLoader } from './course.loader';
import { CoursesController } from './courses.controller';
import { CoursesService } from './courses.service';
import { GroupLoader } from './group.loader';
import { GroupsController } from './groups.controller';
import { GroupsService } from './groups.service';
import { COURSES_OPTIONS, loadCoursesOptions, type CoursesOptions } from './join-code';
import { COURSES_CLOCK, type Clock } from './join-limit';
import { CoursesPublicApi, CoursesPublicApiImpl } from './public-api';
import { CourseUseSource, CourseUseSourceImpl } from './use-source';

/**
 * The `courses` module (ADR 0003, ADR 0007 R60–R62, ADR 0009 R85, R86): manual groups with members from the known users
 * and a join code (`/groups/**`, v1.1) and courses with ordered chapters and course grants (`/courses/**`, Po v1, PV-3);
 * enrollments stay `x-mish-status: planned` (R85). Other modules use it only through index.ts (AR-03): CoursesPublicApi
 * (membership and groups for `chapters`, members and course students for the result filters of PV-5). It imports only
 * `users`, so `chapters` can depend on it; it reads chapters through its own port CourseChapterDirectory (ports.ts),
 * which `chapters` provides app-wide, and tells `chapters` about groups and courses only through events (`GroupDeleted`,
 * `Course*`).
 */
@Module({
  // UsersPublicApi (R61): known users as members, their names and logins in the detail, the creator's name.
  imports: [UsersModule],
  controllers: [GroupsController, CoursesController],
  providers: [
    { provide: CourseUseSource, useClass: CourseUseSourceImpl },
    { provide: COURSES_CLOCK, useValue: ((): Date => new Date()) satisfies Clock },
    { provide: COURSES_OPTIONS, useFactory: (): CoursesOptions => loadCoursesOptions(process.env) },
    GroupsService,
    GroupLoader,
    CoursesService,
    CourseLoader,
    { provide: CoursesPublicApi, useClass: CoursesPublicApiImpl },
  ],
  exports: [CoursesPublicApi, CourseUseSource],
})
export class CoursesModule {}
