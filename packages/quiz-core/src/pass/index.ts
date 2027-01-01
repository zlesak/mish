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

/**
 * The whole percent a quiz score reads as (ASM-045), the one rule for every page that shows one and for the overview's
 * distribution: rounded as people expect (2 of 3 → 67 %), but never up to a threshold it did not reach – the limit of the
 * result, the bands 75 and 90, or 100 – so the number never contradicts the word beside it. `percentage` is the exact
 * one: round once. The epsilon keeps float noise (57.99999999999999 is 58) on its number; real scores differ by 0.01 %
 * or more.
 */
export function shownPercent(percentage: number, passPercent: number | undefined): number {
  const exact = percentage + 1e-9;
  const rounded = Math.round(exact);
  const thresholds = [75, 90, 100, ...(passPercent === undefined ? [] : [passPercent])];
  return thresholds.some((t) => exact < t && rounded >= t) ? Math.floor(exact) : rounded;
}
