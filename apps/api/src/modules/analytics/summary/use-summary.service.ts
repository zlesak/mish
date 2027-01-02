import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import type { ServerFlags } from '@mish/flags/server';
import { KIT_MONGO } from '@mish/service-kit';
import { ResultUseSource } from '../../assessment';
import { CHAPTER_NAMES_LIMIT, ChaptersPublicApi, ChapterUseSource } from '../../chapters';
import { CourseUseSource } from '../../courses';
import { FEATURE_FLAGS } from '../../flags';
import { ModelUseSource } from '../../models';
import { QuizUseSource } from '../../quizzes';
import { UsersUseSource } from '../../users';
import { chapterOpeners } from './chapter-openers';
import {
  buildSummary,
  SUMMARY_MAX_COURSES,
  SUMMARY_MIN_STUDENTS,
  SUMMARY_TIME_ZONE,
  summaryRange,
  type ReadChapter,
  type UseSummary,
} from './use-summary';

export const USE_SUMMARY_CLOCK = Symbol('mish.analytics.use-summary.clock');

/** One computed summary is answered for this long: it reads every result of a year. */
export const SUMMARY_CACHE_MS = 5 * 60_000;

@Injectable()
export class UseSummaryService {
  private cached: { at: number; value: Promise<UseSummary> } | undefined;

  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(FEATURE_FLAGS) private readonly flags: ServerFlags,
    @Inject(USE_SUMMARY_CLOCK) private readonly clock: () => Date,
    private readonly users: UsersUseSource,
    private readonly chapterNames: ChaptersPublicApi,
    private readonly chapters: ChapterUseSource,
    private readonly models: ModelUseSource,
    private readonly quizzes: QuizUseSource,
    private readonly courses: CourseUseSource,
    private readonly results: ResultUseSource,
  ) {}

  summary(): Promise<UseSummary> {
    const now = this.clock();
    if (this.cached && now.getTime() - this.cached.at < SUMMARY_CACHE_MS) return this.cached.value;
    const entry = { at: now.getTime(), value: this.compute(now) };
    this.cached = entry;
    entry.value.catch(() => {
      if (this.cached === entry) this.cached = undefined;
    });
    return entry.value;
  }

  private async compute(now: Date): Promise<UseSummary> {
    const { months, from } = summaryRange(now);
    const [chapters, models, quizzes, courses] = await Promise.all([
      this.chapters.count(),
      this.models.count(),
      this.quizzes.count(),
      this.courses.count(),
    ]);
    const [lastRequests, quizStudents, results, published, openers, recording] = await Promise.all([
      this.users.lastRequestMonths(from, SUMMARY_TIME_ZONE),
      this.results.studentsByMonth(from, SUMMARY_TIME_ZONE),
      this.results.byStudentAndChapter(from),
      this.courses.published(SUMMARY_MAX_COURSES + 1),
      chapterOpeners(this.mongo.db(), from, SUMMARY_MIN_STUDENTS),
      this.flags.isEnabled('analytics.collect'),
    ]);
    // A deleted chapter keeps its records: it is dropped here, before the list is cut.
    const readers: ReadChapter[] = [];
    for (let i = 0; i < openers.length; i += CHAPTER_NAMES_LIMIT) {
      const part = openers.slice(i, i + CHAPTER_NAMES_LIMIT);
      const names = await this.chapterNames.getChapterNames(part.map((o) => o.chapterId));
      for (const o of part) {
        const name = names.get(o.chapterId);
        if (name !== undefined) readers.push({ ...o, name });
      }
    }
    return buildSummary({
      computedAt: now,
      months,
      content: { chapters, models, quizzes, courses },
      lastRequests,
      quizStudents,
      results,
      courses: published,
      readers,
      recording,
    });
  }
}
