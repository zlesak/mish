import 'reflect-metadata';
import type { MongoClient } from 'mongodb';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { testDatabase, type TestDatabase } from '@mish/service-kit/testing/mongo';
import { ModelQuizQuestionsImpl } from '../../../src/modules/quizzes/model-questions';
import { QUIZZES_COLLECTION } from '../../../src/modules/quizzes/quiz';

// The `models` port ModelQuizQuestions (MOD-019, V11-9): texture questions over one model with their position.

const texture = (questionId: string, modelId: string, textureId: string, areaId: string) => ({
  questionId,
  type: 'TEXTURE_CLICK',
  questionText: 'KANAREK-1',
  points: 1,
  modelId,
  textureId,
  key: { areaId },
});

let t: TestDatabase;
beforeAll(async () => {
  t = await testDatabase(inject('mongoUrl'));
  await t.db.collection(QUIZZES_COLLECTION).insertMany([
    {
      _id: 'qz-b',
      name: 'Lebka',
      nameKey: 'lebka',
      modelIds: ['m-1', 'm-2'],
      questions: [
        { questionId: 'q1', type: 'OPEN_TEXT', questionText: 'x', points: 1, key: { acceptableAnswers: ['a'] } },
        texture('q2', 'm-2', 'T', 'area-000000'),
        texture('q3', 'm-1', 'T', 'area-aabbcc'),
      ],
    },
    {
      _id: 'qz-a',
      name: 'Atlas',
      nameKey: 'atlas',
      modelIds: ['m-1'],
      questions: [texture('q1', 'm-1', 'U', 'area-00ff00')],
    },
    {
      _id: 'qz-c',
      name: 'Cizí',
      nameKey: 'cizi',
      modelIds: ['m-2'],
      questions: [texture('q1', 'm-2', 'T', 'area-aabbcc')],
    },
  ] as never[]);
});
afterAll(async () => {
  await t.close();
});

describe('ModelQuizQuestionsImpl (MOD-019)', () => {
  it('MOD-019: quizzes over the model by name, only their texture questions over it, numbered by position', async () => {
    const impl = new ModelQuizQuestionsImpl({ db: () => t.db } as unknown as MongoClient);
    expect(await impl.textureQuestionsUsing('m-1')).toEqual([
      {
        quizId: 'qz-a',
        name: 'Atlas',
        questions: [{ questionId: 'q1', number: 1, textureId: 'U', areaId: 'area-00ff00' }],
      },
      {
        quizId: 'qz-b',
        name: 'Lebka',
        questions: [{ questionId: 'q3', number: 3, textureId: 'T', areaId: 'area-aabbcc' }],
      },
    ]);
    expect(await impl.textureQuestionsUsing('m-9')).toEqual([]);
  });
});
