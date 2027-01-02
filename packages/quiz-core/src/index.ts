// @mish/quiz-core (browser and server): types, limits, normalization, validation, reference/publish checks.
// The answer key never leaves the server through this entry's consumers: grading and the student shape live in
// the server-only entries @mish/quiz-core/attempt and @mish/quiz-core/grading (remotes may not import them, S4).
export * from './types/index.js';
export { QUIZ_LIMITS, ID_PATTERN, RESERVED_IDS, isValidId, MAX_FINDINGS } from './limits/index.js';
export {
  normalizeQuiz,
  tidyAcceptableAnswers,
  foldAnswer,
  matchOpenAnswer,
  type NormalizeOptions,
  type OpenAnswerMatch,
} from './normalize/index.js';
export {
  gradeOf,
  isPassed,
  passPercentOf,
  passPoints,
  shownPercent,
  PASS_PERCENT_DEFAULT,
  type Grade,
  type Score,
} from './pass/index.js';
export { isEmptyAnswer } from './answer/empty.js';
export { sameAnswer } from './answer/same.js';
export { withoutInvisible } from './shared/text.js';
export { newQuestion } from './normalize/new-question.js';
export {
  validateQuiz,
  isValidQuiz,
  parseQuiz,
  maxScore,
  hintHasAnswer,
  type ParseResult,
  type ValidateOptions,
} from './validate/index.js';
export {
  checkQuizRefs,
  checkQuizForPublish,
  quizModelIds,
  type ModelArea,
  type ModelCheckRef,
  type QuizRefs,
} from './publish/index.js';
