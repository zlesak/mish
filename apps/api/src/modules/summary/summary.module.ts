import { Module } from '@nestjs/common';
import { ChaptersModule } from '../chapters';
import { ModelsModule } from '../models';
import { QuizzesModule } from '../quizzes';
import { SummaryController } from './summary.controller';
import { SUMMARY_NOW, SummaryService } from './summary.service';

/**
 * The `summary` module (#254, NAV-008): GET /api/summary, the public counts of published models, chapters and quizzes
 * for the landing page. Reads only through the three modules' count ports (`*PublishedCount`); owns no data.
 */
@Module({
  imports: [ModelsModule, ChaptersModule, QuizzesModule],
  controllers: [SummaryController],
  providers: [SummaryService, { provide: SUMMARY_NOW, useValue: () => Date.now() }],
})
export class SummaryModule {}
