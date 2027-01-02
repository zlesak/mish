// Public API of the `quizzes` module (AR-03). Other modules import only from here.
export { QuizzesModule } from './quizzes.module';
export { QUIZ_SETTINGS_LIMIT, QuizzesPublicApi, type QuizForAttempt, type QuizSettings } from './public-api';
export { QUIZ_BODY_LIMIT, QUIZ_BODY_LIMIT_PATH, QUIZ_WRITE_OPERATIONS } from './body-limit';
export { QuizUseSource } from './use-source';
export { QuizAccessSources, type QuizAccessList, type QuizSource } from './access-sources';
