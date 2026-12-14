import { Inject, Injectable } from '@nestjs/common';
import type { ClientSession, Collection, MongoClient } from 'mongodb';
import { checkQuizRefs, MAX_FINDINGS, type ModelCheckRef } from '@mish/quiz-core';
import { KIT_MONGO } from '@mish/service-kit';
import { QUIZ_ISSUE_MODELS_COLLECTION, toCoreQuiz, type QuizDocument } from './quiz';
import { QuizzesService } from './quizzes.service';

// The guard per model (quiz.ts): the newest model `version` applied. Events of a model are not delivered in order
// (docs/events.md), so an older or repeated one is skipped; the consumers of one model, and every quiz write over it
// (shared/issue-guard.ts), conflict on this document.
export { QUIZ_ISSUE_MODELS_COLLECTION };

export interface IssueModelDocument {
  /** The model's id. */
  _id: string;
  /** The newest model version recomputed for (ModelDeleted carries last + 1, a tombstone); absent until an event. */
  version?: number;
  /** Bumped by every quiz write over the model (shared/issue-guard.ts). */
  writes?: number;
}

/**
 * The stored `issueCount` of quizzes after a model changed (QZ-049, ADR 0009 R88, #233): every quiz over the model is
 * checked again exactly as the detail checks it (`checkQuizRefs` 'publish', QZ-043) against the models read now from
 * `models` (`ModelsPublicApi.getAreas` and `getPublishedModels` through `QuizzesService.modelRefs`), so the result never
 * depends on what the event carries. Runs in the consumer's transaction and writes the model's guard first; every quiz
 * write over the model touches the same guard before it reads the areas (shared/issue-guard.ts), so a concurrent write
 * – also one that newly adds a quiz to the model, which this cursor cannot see – conflicts with it and one of them
 * retries. Every recomputed quiz also gets `issueSync + 1`.
 */
@Injectable()
export class QuizIssueProjection {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    private readonly quizzes: QuizzesService,
  ) {}

  private get seen(): Collection<IssueModelDocument> {
    return this.mongo.db().collection<IssueModelDocument>(QUIZ_ISSUE_MODELS_COLLECTION);
  }

  /** Recomputes every quiz over `modelId` for the model's `version`; returns how many were recomputed (0 = skipped). */
  async recompute(modelId: string, version: number, session: ClientSession): Promise<number> {
    const seen = await this.seen.findOne({ _id: modelId }, { session });
    if (seen?.version !== undefined && seen.version >= version) return 0;
    await this.seen.updateOne({ _id: modelId }, { $set: { version } }, { session, upsert: true });
    // The models of all these quizzes, each read once for the whole run (a quiz may use several).
    const refs = new Map<string, ModelCheckRef>();
    const read = new Set<string>();
    let count = 0;
    // A cursor over the index `modelIds` (the driver fetches in batches, not the whole result).
    const cursor = this.quizzes.collection.find({ modelIds: modelId }, { session });
    for await (const doc of cursor) {
      const missing = doc.modelIds.filter((id) => !read.has(id));
      if (missing.length > 0) {
        for (const [id, ref] of await this.quizzes.modelRefs(missing)) refs.set(id, ref);
        for (const id of missing) read.add(id);
      }
      await this.store(doc, refs, session);
      count++;
    }
    return count;
  }

  private async store(doc: QuizDocument, refs: ReadonlyMap<string, ModelCheckRef>, session: ClientSession) {
    const models = new Map(doc.modelIds.flatMap((id) => (refs.has(id) ? [[id, refs.get(id)!] as const] : [])));
    const issueCount = checkQuizRefs(toCoreQuiz(doc), { models }, 'publish').slice(0, MAX_FINDINGS).length;
    // Not the quiz's version: this is no edit of the quiz (QZ-033), only of its derived count.
    await this.quizzes.collection.updateOne(
      { _id: doc._id },
      { $set: { issueCount }, $inc: { issueSync: 1 } },
      { session },
    );
  }
}
