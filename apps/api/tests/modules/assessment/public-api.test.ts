import type { MongoClient } from 'mongodb';
import { describe, expect, it } from 'vitest';
import { AssessmentPublicApiImpl } from '../../../src/modules/assessment/public-api';
import type { ResultsService } from '../../../src/modules/assessment/results.service';

// AN-5: the quiz-owner fact of quiz.read-study-impact, from the overview's projection.

describe('AssessmentPublicApi.quizOwnership', () => {
  const results = {
    quizKnown: async (id: string) => id !== 'gone',
    ownerOf: async (id: string) => (id === 'q1' ? 'alice' : null),
  };
  // quizOwnership reads only the results service; the Mongo client and the clock serve runningAttemptModelVersion (AN-7).
  const api = new AssessmentPublicApiImpl(
    null as unknown as MongoClient,
    () => new Date(0),
    results as unknown as ResultsService,
  );
  it('the last known owner, null owner for a quiz without one, null when nobody knows the quiz (404)', async () => {
    expect(await api.quizOwnership('q1')).toEqual({ ownerId: 'alice' });
    expect(await api.quizOwnership('q2')).toEqual({ ownerId: null });
    expect(await api.quizOwnership('gone')).toBeNull();
  });
});
