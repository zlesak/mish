/** Verbal grade of a result (ASM-045): ≥ 90 % excellent, ≥ 75 % good, ≥ 60 % passed, otherwise failed. */
export type Grade = 'excellent' | 'good' | 'passed' | 'failed';

export function gradeOf(percentage: number): Grade {
  if (percentage >= 90) return 'excellent';
  if (percentage >= 75) return 'good';
  if (percentage >= 60) return 'passed';
  return 'failed';
}

/** Status badge tone of a grade: never the colour alone, the badge carries the word too (WCAG 1.4.1). */
export const gradeTone = { excellent: 'success', good: 'success', passed: 'warning', failed: 'danger' } as const;
