import { Module } from '@nestjs/common';
import { ChaptersModule } from '../chapters';
import { CoursesModule } from '../courses';
import { ModelsModule } from '../models';
import { QuizzesModule, QuizzesPublicApi } from '../quizzes';
import { UsersModule } from '../users';
import { AttemptsController, ResultsController, TrialsController } from './assessment.controller';
import { AttemptsService } from './attempts.service';
import {
  AttemptLoader,
  QuizResultsLoader,
  QuizTakeLoader,
  QuizTrialLoader,
  ResultDetailLoader,
  ResultLoader,
} from './loaders';
import { QuizOwnersConsumer } from './owners.consumer';
import { QuizzesForAssessment } from './ports';
import { AssessmentPublicApi, AssessmentPublicApiImpl } from './public-api';
import { ResultScope } from './result-scope';
import { ResultStudentsService } from './result-students';
import { ResultsService } from './results.service';
import { TextPlaces } from './text-places';
import { AttemptSnapshotFilesModule } from './snapshot-files';
import { ASSESSMENT_CLOCK, type Clock } from './time';
import { ResultUseSource, ResultUseSourceImpl } from './use-source';

// The `assessment` module (#27, ADR 0006 R44–R50, R52): attempts with server time, per-question saves, submission and
// close, results and the per-quiz overview. Other modules use it only through index.ts (AR-03).
@Module({
  // UsersPublicApi (R32): student names in teachers' result lists. QuizzesPublicApi (M3-4): the quiz with its key for a
  // new attempt and the current showCorrectAnswers (R47); it implements the port this module owns (ports.ts).
  // ModelsModule: the module graph keeps `assessment` → `models` (ports.ts); the confusion matrix names areas from the
  // results' own snapshots since PV-6 (AN-065, MOD-033), not through `ModelAreaNames`.
  // AttemptSnapshotFilesModule (global): the `models` port attempt-snapshot (FILE-028, V11-9), read-only.
  // CoursesPublicApi (PV-5, R87): owners and current members of the group / course a result filter names.
  // ChaptersModule (QZ-094): who may read a chapter and which subchapters it has now (text-places.ts).
  imports: [UsersModule, ChaptersModule, QuizzesModule, ModelsModule, AttemptSnapshotFilesModule, CoursesModule],
  controllers: [TrialsController, AttemptsController, ResultsController],
  providers: [
    { provide: ResultUseSource, useClass: ResultUseSourceImpl },
    AttemptsService,
    ResultsService,
    ResultScope,
    ResultStudentsService,
    TextPlaces,
    QuizOwnersConsumer,
    QuizTakeLoader,
    QuizTrialLoader,
    AttemptLoader,
    ResultLoader,
    ResultDetailLoader,
    QuizResultsLoader,
    { provide: ASSESSMENT_CLOCK, useValue: ((): Date => new Date()) satisfies Clock },
    { provide: QuizzesForAssessment, useExisting: QuizzesPublicApi },
    { provide: AssessmentPublicApi, useClass: AssessmentPublicApiImpl },
  ],
  exports: [AssessmentPublicApi, ResultUseSource],
})
export class AssessmentModule {}
