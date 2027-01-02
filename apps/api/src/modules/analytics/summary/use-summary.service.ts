import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import type { ServerFlags } from '@mish/flags/server';
import { KIT_MONGO } from '@mish/service-kit';
import { ResultUseSource } from '../../assessment';
import { ChaptersPublicApi, ChapterUseSource } from '../../chapters';
import { CourseUseSource } from '../../courses';
import { FEATURE_FLAGS } from '../../flags';
import { ModelUseSource } from '../../models';
import { QuizUseSource } from '../../quizzes';
import { UsersUseSource } from '../../users';
import { chapterOpeners } from './chapter-openers';
import {
  courseFigures,
  fromMinimum,
  SUMMARY_MAX_CHAPTERS,
  SUMMARY_MAX_COURSES,
  SUMMARY_MIN_STUDENTS,
  SUMMARY_TIME_ZONE,
  summaryRange,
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
      // Twice as many as shown: a deleted chapter keeps its records and is left out below.
      chapterOpeners(this.mongo.db(), from, SUMMARY_MIN_STUDENTS, 2 * SUMMARY_MAX_CHAPTERS),
      this.flags.isEnabled('analytics.collect'),
    ]);
    const names = await this.chapterNames.getChapterNames(openers.map((o) => o.chapterId));
    const figures = courseFigures(published.slice(0, SUMMARY_MAX_COURSES), results);
    return {
      computedAt: now.toISOString(),
      fromMonth: months[0]!,
      toMonth: months.at(-1)!,
      minStudents: SUMMARY_MIN_STUDENTS,
      content: { chapters, models, quizzes, courses },
      months: months.map((month) => ({
        month,
        lastRequestPeople: lastRequests.get(month) ?? 0,
        quizStudents: fromMinimum(quizStudents.get(month) ?? 0),
      })),
      attempts: figures.attempts,
      readChapters: {
        recording,
        chapters: openers
          .flatMap((o) => {
            const name = names.get(o.chapterId);
            return name === undefined ? [] : [{ chapterId: o.chapterId, name, students: o.students }];
          })
          .slice(0, SUMMARY_MAX_CHAPTERS),
      },
      courses: { truncated: published.length > SUMMARY_MAX_COURSES, rows: figures.rows },
    };
  }
}
