// How a grade of @mish/quiz-core (`gradeOf`, ASM-045) shows.

/** Status badge tone of a grade: never the colour alone, the badge carries the word too (WCAG 1.4.1). */
export const gradeTone = { excellent: 'success', good: 'success', passed: 'success', failed: 'danger' } as const;
