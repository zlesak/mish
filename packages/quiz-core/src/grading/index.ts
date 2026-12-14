// @mish/quiz-core/grading – SERVER ONLY (S4: scoring happens only on the server; remotes must not import it, guard in
// tools/guards). The API never accepts a score from a client.
export {
  grade,
  isCorrect,
  correctAnswerOf,
  type GradeResult,
  type GradedArea,
  type GradedItem,
  type Outcome,
  type SubmittedAnswer,
} from './grade.js';
export { resultView, type ResultItemView, type ResultView } from '../result/index.js';
