// The pass limit of a quiz (#1021, ASM-045): one rule of "passed" and of the verbal grade, shared by the server and the
// browser. It compares points in whole numbers, so no float or rounded percentage ever decides.

/** What a quiz and an attempt without a stored limit need to pass. */
export const PASS_PERCENT_DEFAULT = 60;

export type Grade = 'excellent' | 'good' | 'passed' | 'failed';

export interface Score {
  readonly totalScore: number;
  readonly maxScore: number;
}

/** The limit of a quiz, an attempt or a result as stored or sent. */
export const passPercentOf = (stored: number | null | undefined): number => stored ?? PASS_PERCENT_DEFAULT;

const reaches = ({ totalScore, maxScore }: Score, percent: number): boolean =>
  maxScore > 0 && totalScore * 100 >= percent * maxScore;

export const isPassed = (score: Score, passPercent: number | null | undefined): boolean =>
  reaches(score, passPercentOf(passPercent));

/** Below the limit always failed; above it excellent from 90 %, good from 75 %. */
export function gradeOf(score: Score, passPercent: number | null | undefined): Grade {
  if (!isPassed(score, passPercent)) return 'failed';
  if (reaches(score, 90)) return 'excellent';
  return reaches(score, 75) ? 'good' : 'passed';
}

/** The fewest points that pass a quiz of `maxScore` points. */
export const passPoints = (maxScore: number, passPercent: number): number =>
  Math.floor((passPercent * maxScore + 99) / 100);
