import { Global, Inject, Injectable, Module } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO } from '@mish/service-kit';
import { ModelQuizQuestions, type ModelQuizUse } from '../models';
import { QUIZZES_COLLECTION, type QuizDocument } from './quiz';

/** Quizzes read for one preview; more is a pathological model (the impact list itself stops at 200, model.yaml). */
export const MODEL_QUIZZES_LIMIT = 1000;

/**
 * The `models` port ModelQuizQuestions (MOD-019, R63): the texture questions over a model, from the quizzes' own
 * collection (index `modelIds`). The answer key (`areaColor`) stays in server memory: `models` only compares it with
 * the areas and returns question numbers.
 */
@Injectable()
export class ModelQuizQuestionsImpl extends ModelQuizQuestions {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {
    super();
  }

  override async textureQuestionsUsing(modelId: string): Promise<readonly ModelQuizUse[]> {
    const docs = await this.mongo
      .db()
      .collection<QuizDocument>(QUIZZES_COLLECTION)
      .find({ modelIds: modelId }, { projection: { name: 1, questions: 1 } })
      .sort({ nameKey: 1, _id: 1 })
      .limit(MODEL_QUIZZES_LIMIT)
      .toArray();
    return docs.map((doc) => ({
      quizId: doc._id,
      name: doc.name,
      questions: doc.questions.flatMap((q, i) =>
        q.type === 'TEXTURE_CLICK' && q.modelId === modelId
          ? [{ questionId: q.questionId, number: i + 1, textureId: q.textureId, areaColor: q.key.areaColor }]
          : [],
      ),
    }));
  }
}

/**
 * Provides ModelQuizQuestions app-wide. Global, so ModelsModule gets it without importing `quizzes` (which imports
 * `models`): the TS and Nest dependencies stay one-way (quizzes → models). Depends only on Mongo; QuizzesModule imports it.
 */
@Global()
@Module({
  providers: [{ provide: ModelQuizQuestions, useClass: ModelQuizQuestionsImpl }],
  exports: [ModelQuizQuestions],
})
export class ModelQuizQuestionsModule {}
