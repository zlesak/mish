import { Inject, Injectable } from '@nestjs/common';
import { ChaptersPublishedCount } from '../chapters';
import { ModelsPublishedCount } from '../models';
import { QuizzesPublishedCount } from '../quizzes';

/** NAV-008: counts of published content, numbers only (docs/api/summary.yaml `PublicSummary`). */
export interface PublicSummary {
  readonly models: number;
  readonly chapters: number;
  readonly quizzes: number;
}

/** How long the three counts are reused before the database is asked again (the response's max-age is the same). */
export const SUMMARY_TTL_MS = 60_000;

/** Wall clock of the cache; a test replaces it (the counts are not worth a clock port of the kit). */
export const SUMMARY_NOW = Symbol('SUMMARY_NOW');

/**
 * Counts of published models, chapters and quizzes for the landing page, asked of the modules' count ports (no
 * authorization there, none needed: a number says nothing about content). Cached in memory for SUMMARY_TTL_MS, so
 * anonymous traffic on `/` costs three `countDocuments` a minute whatever its volume; concurrent requests on an empty
 * cache share one query; a failure is never cached (the next request asks again).
 */
@Injectable()
export class SummaryService {
  private cached: { readonly value: PublicSummary; readonly expires: number } | undefined;
  private inflight: Promise<PublicSummary> | undefined;

  constructor(
    private readonly models: ModelsPublishedCount,
    private readonly chapters: ChaptersPublishedCount,
    private readonly quizzes: QuizzesPublishedCount,
    @Inject(SUMMARY_NOW) private readonly now: () => number,
  ) {}

  get(): Promise<PublicSummary> {
    if (this.cached !== undefined && this.now() < this.cached.expires) return Promise.resolve(this.cached.value);
    this.inflight ??= this.count().finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async count(): Promise<PublicSummary> {
    const [models, chapters, quizzes] = await Promise.all([
      this.models.countPublished(),
      this.chapters.countPublished(),
      this.quizzes.countPublished(),
    ]);
    const value = { models, chapters, quizzes };
    this.cached = { value, expires: this.now() + SUMMARY_TTL_MS };
    return value;
  }
}
