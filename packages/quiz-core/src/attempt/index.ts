// @mish/quiz-core/attempt – SERVER ONLY (S4: remotes must not import it, guard in tools/guards). The snapshot carries
// the answer key; only toStudentQuestions output may leave the server during an attempt.
export type {
  AttemptPlan,
  AttemptSnapshot,
  LetterColor,
  PlanLetter,
  ModelRef,
  QuestionPlan,
  SnapshotQuestion,
  SnapshotTextureQuestion,
  StudentModel,
  StudentQuestion,
  TextureFile,
} from './types.js';
export { seededRng, shuffle, type Rng } from './rng.js';
export { createAttemptPlan, letterName } from './plan.js';
export { toStudentQuestions } from './student.js';
export { snapshotForAttempt, MAX_AREAS, type SnapshotResult } from './snapshot.js';
export { checkAnswer, type AnswerCheck } from './answer.js';
