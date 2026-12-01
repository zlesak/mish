import { Module } from '@nestjs/common';
import { UsersModule } from '../users';
import { GroupLoader } from './group.loader';
import { GroupsController } from './groups.controller';
import { GroupsService } from './groups.service';
import { COURSES_OPTIONS, loadCoursesOptions, type CoursesOptions } from './join-code';
import { COURSES_CLOCK, type Clock } from './join-limit';
import { CoursesPublicApi, CoursesPublicApiImpl } from './public-api';

/**
 * The `courses` module (ADR 0003, ADR 0007 R60–R62): in v1.1 only manual groups with members from the known users and a
 * join code (`/groups/**`); courses and enrollments come after v1.1 (their operations stay `x-mish-status: planned`).
 * Other modules use it only through index.ts (AR-03): CoursesPublicApi (membership and groups for `chapters`). It
 * imports only `users`, so `chapters` can depend on it; `chapters` hears about deleted groups through `GroupDeleted`.
 */
@Module({
  // UsersPublicApi (R61): known users as members, their names and logins in the detail, the creator's name.
  imports: [UsersModule],
  controllers: [GroupsController],
  providers: [
    { provide: COURSES_CLOCK, useValue: ((): Date => new Date()) satisfies Clock },
    { provide: COURSES_OPTIONS, useFactory: (): CoursesOptions => loadCoursesOptions(process.env) },
    GroupsService,
    GroupLoader,
    { provide: CoursesPublicApi, useClass: CoursesPublicApiImpl },
  ],
  exports: [CoursesPublicApi],
})
export class CoursesModule {}
