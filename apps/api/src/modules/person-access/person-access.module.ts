import { Module } from '@nestjs/common';
import { ChaptersModule } from '../chapters';
import { CoursesModule } from '../courses';
import { QuizzesModule } from '../quizzes';
import { UsersModule } from '../users';
import { PersonAccessController } from './person-access.controller';
import { PersonAccessService } from './person-access.service';

/** What one person can open and why (#1061, AUTH-029): it only puts together what other modules decide. */
@Module({
  imports: [ChaptersModule, QuizzesModule, CoursesModule, UsersModule],
  controllers: [PersonAccessController],
  providers: [PersonAccessService],
})
export class PersonAccessModule {}
