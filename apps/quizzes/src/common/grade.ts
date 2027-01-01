/**
 * Verbal grade of a result (ASM-045): ≥ 90 % excellent, ≥ 75 % good, ≥ 60 % passed, otherwise failed. One copy for the
 * student's result page and the results listing (DEVCR-M3-10 NIT-6).
 */
export type Grade = 'excellent' | 'good' | 'passed' | 'failed';

/** The least percentage that passes a quiz; said before the start, in the result and in the editor (#1000). */
export const PASS_PERCENT = 60;

export function gradeOf(percentage: number): Grade {
  if (percentage >= 90) return 'excellent';
  if (percentage >= 75) return 'good';
  if (percentage >= PASS_PERCENT) return 'passed';
  return 'failed';
}

/** Status badge tone of a grade: never the colour alone, the badge carries the word too (WCAG 1.4.1). */
export const gradeTone = { excellent: 'success', good: 'success', passed: 'success', failed: 'danger' } as const;
