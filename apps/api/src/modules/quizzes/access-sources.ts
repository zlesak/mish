import { Inject, Injectable } from '@nestjs/common';
import type { Filter, MongoClient } from 'mongodb';
import { KIT_MATRIX, KIT_MONGO, type PermissionMatrix, type Principal } from '@mish/service-kit';
import { ChapterAccessSources, type AccessItem, type AccessList, type AccessSource } from '../chapters';
import { readableQuizFilter, readFilter } from './access';
import { QUIZZES_COLLECTION, type QuizDocument } from './quiz';

export type QuizSource = AccessSource | { readonly kind: 'no-chapter' };

export interface QuizAccessItem extends Omit<AccessItem, 'sources'> {
  readonly sources: readonly QuizSource[];
}

export interface QuizAccessList extends Omit<AccessList, 'elements'> {
  readonly elements: readonly QuizAccessItem[];
}

/**
 * The quizzes of `ChapterAccessSources` (AUTH-029): whether one is open is the answer of the list of quizzes asked as
 * that person (QZ-042, chapter-access); its sources are those of its chapter, or none is needed (Q11 A).
 */
@Injectable()
export class QuizAccessSources {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
    private readonly chapters: ChapterAccessSources,
  ) {}

  private get collection() {
    return this.mongo.db().collection<QuizDocument>(QUIZZES_COLLECTION);
  }

  async list(person: Principal, limit: number, endedSince: Date): Promise<QuizAccessList> {
    const ids = (await this.collection.distinct('chapterId', { state: 'published', chapterId: { $ne: null } })).filter(
      (id): id is string => typeof id === 'string',
    );
    const chapters = await this.chapters.of(person, ids, endedSince);
    const of = (status: 'open' | 'other') =>
      [...chapters.values()].filter((c) => (c.status === 'open') === (status === 'open')).map((c) => c.id);
    const open = await readFilter(readableQuizFilter(this.matrix, person), person, () => Promise.resolve(of('open')));
    const openWhere: Filter<QuizDocument> = open ?? { _id: { $in: [] } };
    const otherWhere: Filter<QuizDocument> = { state: 'published', chapterId: { $in: of('other') } };
    const page = (where: Filter<QuizDocument>) =>
      this.collection
        .find(where, { projection: { name: 1, chapterId: 1 } })
        .sort({ nameKey: 1, _id: 1 })
        .limit(limit)
        .toArray();
    const [opened, openTotal, other, otherTotal] = await Promise.all([
      page(openWhere),
      this.collection.countDocuments(openWhere),
      page(otherWhere),
      this.collection.countDocuments(otherWhere),
    ]);
    return {
      openTotal,
      otherTotal,
      elements: [...opened, ...other].map((doc): QuizAccessItem => {
        const chapter = doc.chapterId === null ? undefined : chapters.get(doc.chapterId);
        return {
          id: doc._id,
          name: doc.name,
          status: chapter?.status ?? 'open',
          sources: chapter?.sources ?? [{ kind: 'no-chapter' }],
        };
      }),
    };
  }
}
