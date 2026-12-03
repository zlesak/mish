import { describe, expect, it } from 'vitest';
import { AssessmentPublicApiImpl } from './public-api';
import type { ResultsService } from './results.service';

// AN-5: the quiz-owner fact of quiz.read-study-impact, from the overview's projection.

describe('AssessmentPublicApi.quizOwnership', () => {
  const results = {
    quizKnown: async (id: string) => id !== 'gone',
    ownerOf: async (id: string) => (id === 'q1' ? 'alice' : null),
  };
  const api = new AssessmentPublicApiImpl(results as unknown as ResultsService);
  it('the last known owner, null owner for a quiz without one, null when nobody knows the quiz (404)', async () => {
    expect(await api.quizOwnership('q1')).toEqual({ ownerId: 'alice' });
    expect(await api.quizOwnership('q2')).toEqual({ ownerId: null });
    expect(await api.quizOwnership('gone')).toBeNull();
  });
});
