import { Module } from '@nestjs/common';
import { ChaptersModule } from '../chapters';
import { ModelsModule } from '../models';
import { UsersModule, UsersPublicApi } from '../users';
import { ChapterDeletedConsumer } from './chapter-deleted.consumer';
import { IssuesListing } from './issues-listing';
import { QuizOwnerDirectory } from './ports';
import { QuizzesPublicApi, QuizzesPublicApiImpl } from './public-api';
import { QuizLoader } from './quiz.loader';
import { QuizzesController } from './quizzes.controller';
import { QuizzesService } from './quizzes.service';

// The `quizzes` module (#26, #58, ADR 0006): quizzes with their answer key, state, owner and events. Other modules use
// it only through index.ts (AR-03): QuizzesPublicApi (assessment, M3-5).
@Module({
  // ModelsPublicApi (R43): models, textures and areas of texture questions, getModelForQuiz for attempts.
  // ChaptersPublicApi (QZ-004, R49): chapter names and the chapter-access condition.
  // UsersPublicApi (R32): creator name and known teachers for changeQuizOwner.
  imports: [ModelsModule, ChaptersModule, UsersModule],
  controllers: [QuizzesController],
  providers: [
    QuizzesService,
    IssuesListing,
    QuizLoader,
    ChapterDeletedConsumer,
    { provide: QuizzesPublicApi, useClass: QuizzesPublicApiImpl },
    {
      provide: QuizOwnerDirectory,
      inject: [UsersPublicApi],
      useFactory: (users: UsersPublicApi): QuizOwnerDirectory => ({ isTeacher: (sub) => users.isTeacher(sub) }),
    },
  ],
  exports: [QuizzesPublicApi],
})
export class QuizzesModule {}
