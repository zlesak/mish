import { Module } from '@nestjs/common';
import { ChaptersModule } from '../chapters';
import { ModelsModule } from '../models';
import { UsersModule, UsersPublicApi } from '../users';
import { QuizAccessSources } from './access-sources';
import { ChapterDeletedConsumer } from './chapter-deleted.consumer';
import { IssuesListing } from './issues-listing';
import { QuizIssueProjection } from './issue-projection';
import { QuizModelChangedConsumer } from './model-changed.consumer';
import { ModelQuizQuestionsModule } from './model-questions';
import { QuizOwnerDirectory } from './ports';
import { QuizzesPublicApi, QuizzesPublicApiImpl } from './public-api';
import { QuizLoader } from './quiz.loader';
import { QuizzesController } from './quizzes.controller';
import { QuizzesService } from './quizzes.service';
import { QuizUseSource, QuizUseSourceImpl } from './use-source';

// The `quizzes` module (#26, #58, ADR 0006): quizzes with their answer key, state, owner and events. Other modules use
// it only through index.ts (AR-03): QuizzesPublicApi (assessment, M3-5).
@Module({
  // ModelsPublicApi (R43): models, textures and areas of texture questions, getModelForQuiz for attempts.
  // ChaptersPublicApi (QZ-004, R49): chapter names and the chapter-access condition.
  // UsersPublicApi (R32): creator name and known teachers for changeQuizOwner.
  // ModelQuizQuestionsModule (global): the `models` port of the impact preview (MOD-019), one-way like search-index.
  imports: [ModelsModule, ChaptersModule, UsersModule, ModelQuizQuestionsModule],
  controllers: [QuizzesController],
  providers: [
    { provide: QuizUseSource, useClass: QuizUseSourceImpl },
    QuizzesService,
    QuizAccessSources,
    IssuesListing,
    QuizLoader,
    ChapterDeletedConsumer,
    // QZ-049 (PV-8): model events → the stored issueCount of the quizzes over the model.
    QuizIssueProjection,
    QuizModelChangedConsumer,
    { provide: QuizzesPublicApi, useClass: QuizzesPublicApiImpl },
    {
      provide: QuizOwnerDirectory,
      inject: [UsersPublicApi],
      useFactory: (users: UsersPublicApi): QuizOwnerDirectory => ({ isTeacher: (sub) => users.isTeacher(sub) }),
    },
  ],
  exports: [QuizzesPublicApi, QuizAccessSources, QuizUseSource],
})
export class QuizzesModule {}
