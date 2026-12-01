/** The verbal grade of a result (ASM-045): >= 90 % excellent, >= 75 % good, >= 60 % passed, otherwise failed. */
export type Grade = 'excellent' | 'good' | 'passed' | 'failed';

export function gradeOf(percentage: number): Grade {
  if (percentage >= 90) return 'excellent';
  if (percentage >= 75) return 'good';
  if (percentage >= 60) return 'passed';
  return 'failed';
}
