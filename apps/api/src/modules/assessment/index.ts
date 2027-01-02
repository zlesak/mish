// Public API of the `assessment` module (AR-03). Other modules import only from here.
export { AssessmentModule } from './assessment.module';
export { AssessmentPublicApi, type TextureQuestionRef as ResultTextureQuestion } from './public-api';
export { QuizzesForAssessment, type QuizForAttempt } from './ports';
export { ATTEMPT_ANSWER_BODY_LIMIT, ATTEMPT_ANSWER_BODY_LIMIT_PATH } from './body-limit';
export { TRIAL_SCORE_BODY_LIMIT, TRIAL_SCORE_BODY_LIMIT_PATH } from './body-limit';
export { ResultUseSource, type StudentChapterResults } from './use-source';
