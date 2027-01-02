import { Module } from '@nestjs/common';
import { AssessmentModule } from '../../assessment';
import { ChaptersModule } from '../../chapters';
import { CoursesModule } from '../../courses';
import { ModelsModule } from '../../models';
import { QuizzesModule } from '../../quizzes';
import { UsersModule } from '../../users';
import { UseSummaryController } from './use-summary.controller';
import { USE_SUMMARY_CLOCK, UseSummaryService } from './use-summary.service';

/** The administrator's summary of use (#1061): composed from the ports the other modules export (AR-03). */
@Module({
  imports: [UsersModule, ChaptersModule, ModelsModule, QuizzesModule, CoursesModule, AssessmentModule],
  controllers: [UseSummaryController],
  providers: [UseSummaryService, { provide: USE_SUMMARY_CLOCK, useValue: (): Date => new Date() }],
})
export class UseSummaryModule {}
