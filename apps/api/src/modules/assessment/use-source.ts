import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import { KIT_MONGO } from '@mish/service-kit';
import { RESULTS_COLLECTION } from './attempt';

/** The finished attempts of one student at the quizzes of one chapter (null = quizzes without a chapter). */
export interface StudentChapterResults {
  /** Only for counting distinct students inside the server; never part of a response or a log. */
  readonly userId: string;
  readonly chapterId: string | null;
  readonly attempts: number;
  readonly percentageSum: number;
}

/**
 * #1061 (analytics, the administrator's summary of use): aggregates of the stored results of students (`learner: true`,
 * #383) created at or after `from`, served by the index `results_created`. A port of its own.
 */
export abstract class ResultUseSource {
  /** Distinct students with a finished attempt per month (`YYYY-MM` in `timeZone`). */
  abstract studentsByMonth(from: Date, timeZone: string): Promise<ReadonlyMap<string, number>>;
  abstract byStudentAndChapter(from: Date): Promise<readonly StudentChapterResults[]>;
}

@Injectable()
export class ResultUseSourceImpl extends ResultUseSource {
  constructor(@Inject(KIT_MONGO) private readonly mongo: MongoClient) {
    super();
  }

  private results() {
    return this.mongo.db().collection(RESULTS_COLLECTION);
  }

  override async studentsByMonth(from: Date, timeZone: string): Promise<ReadonlyMap<string, number>> {
    const rows = await this.results()
      .aggregate<{ _id: string; n: number }>(
        [
          { $match: { created: { $gte: from }, learner: true } },
          {
            $group: {
              _id: {
                m: { $dateToString: { date: '$created', format: '%Y-%m', timezone: timeZone } },
                u: '$userId',
              },
            },
          },
          { $group: { _id: '$_id.m', n: { $sum: 1 } } },
        ],
        { allowDiskUse: true },
      )
      .toArray();
    return new Map(rows.map((r) => [r._id, r.n]));
  }

  override async byStudentAndChapter(from: Date): Promise<readonly StudentChapterResults[]> {
    const rows = await this.results()
      .aggregate<{ _id: { u: string; c: string | null }; n: number; sum: number }>(
        [
          { $match: { created: { $gte: from }, learner: true } },
          { $group: { _id: { u: '$userId', c: '$chapterId' }, n: { $sum: 1 }, sum: { $sum: '$percentage' } } },
        ],
        { allowDiskUse: true },
      )
      .toArray();
    return rows.map((r) => ({
      userId: r._id.u,
      chapterId: r._id.c ?? null,
      attempts: r.n,
      percentageSum: r.sum,
    }));
  }
}
