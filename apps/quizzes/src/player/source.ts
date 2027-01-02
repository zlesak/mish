// Where the player reads the attempt from and sends the answers to: the student's attempt in the API, or a trial held in
// the page (QZ-080, trial/trialSource.ts). The player is the same for both.
import { createContext, type ReactNode } from 'react';
import {
  getQuizAttempt,
  saveAttemptAnswer,
  submitQuizAttempt,
  type AnswerSave,
  type AnswerSaved,
  type Attempt,
  type AttemptSubmit,
  type QuizResult,
  type SubmittedResult,
} from '@mish/api-client/assessment';

/** `notCounted` (ASM-097): questions whose answer in the submission the result does not hold; absent = it took them all. */
export type SubmitResult = QuizResult & Partial<Pick<SubmittedResult, 'notCounted'>>;

export interface AttemptSource {
  read: (options?: RequestInit) => Promise<Attempt>;
  save: (questionId: string, body: AnswerSave) => Promise<AnswerSaved>;
  submit: (body: AttemptSubmit, options: RequestInit) => Promise<SubmitResult>;
  /** A trial: nothing of it is kept, so nothing is said about saving and leaving asks nothing (ASM-093). */
  trial?: {
    /** Stands in the bar all the time. */
    mark: ReactNode;
    /** Said above the question: what the trial left out. */
    notice: ReactNode;
  };
}

export const apiSource = (attemptId: string): AttemptSource => ({
  read: (options) => getQuizAttempt(attemptId, options),
  save: (questionId, body) => saveAttemptAnswer(attemptId, questionId, body),
  submit: (body, options) => submitQuizAttempt(attemptId, body, options),
});

/** Inside the player of a trial: its clicks on a model are not recorded. */
export const TrialContext = createContext(false);
