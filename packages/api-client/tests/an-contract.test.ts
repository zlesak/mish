// What phase 3 (ADR 0008, AN-2…AN-9) builds on: learning events from the browser (R71, R78, R81), the student's own
// summary and data with the objection (R74, R76), teacher aggregates (R75) and the research export (R80). Removing one
// from docs/api breaks this file at typecheck once the client is regenerated, and check:generated fails until it is.
import { describe, expect, expectTypeOf, it } from 'vitest';
import type {
  ChapterReach,
  LearningArea,
  LearningData,
  LearningSummary,
  ModelProblemAreas,
  QuizStudyImpact,
} from '../src/generated/analytics';
import {
  GetMyLearningSummaryResponse,
  GetQuizStudyImpactResponse,
  IngestLearningEventsBody,
  StartLearningExportBody,
  UpdateMyLearningPreferencesBody,
} from '../src/generated/analytics.zod';
import type { QuizResultsOverview } from '../src/generated/assessment';
import { OperationKind } from '../src/generated/operations';

const release = '1.4.0';
const dwell = { kind: 'subchapter-dwell', chapterId: 'ch-1', subchapterId: 'h2', durationMs: 60_000 };

describe('R71/R78/R81 learning events from the browser (AN-7)', () => {
  it('a batch carries the release and 1–20 events of three kinds; no identity, no verb from the client', () => {
    expect(Object.keys(IngestLearningEventsBody.shape)).toEqual(['release', 'events']);
    expect(IngestLearningEventsBody.safeParse({ release, events: [dwell] }).success).toBe(true);
    expect(IngestLearningEventsBody.safeParse({ release, events: [] }).success).toBe(false);
    expect(IngestLearningEventsBody.safeParse({ release, events: Array(21).fill(dwell) }).success).toBe(false);
    expect(IngestLearningEventsBody.safeParse({ release, events: [{ ...dwell, kind: 'completed' }] }).success).toBe(
      false,
    );
  });

  it('values are bounded: a day of dwell at most, UV in 0–1 as a pair, gesture counts capped', () => {
    expect(
      IngestLearningEventsBody.safeParse({ release, events: [{ ...dwell, durationMs: 86_400_001 }] }).success,
    ).toBe(false);
    const select = { kind: 'area-select', modelId: 'm-1', textureId: 't-1', uv: [0.5, 0.25], context: 'model' };
    expect(IngestLearningEventsBody.safeParse({ release, events: [select] }).success).toBe(true);
    expect(IngestLearningEventsBody.safeParse({ release, events: [{ ...select, uv: [0.5] }] }).success).toBe(false);
    expect(IngestLearningEventsBody.safeParse({ release, events: [{ ...select, uv: [1.5, 0] }] }).success).toBe(false);
    const view = { kind: 'model-view', modelId: 'm-1', durationMs: 1000, rot: 1_000_001, zoom: 0, tex: 0 };
    expect(IngestLearningEventsBody.safeParse({ release, events: [view] }).success).toBe(false);
  });
});

describe('R74/R76 the student about herself (AN-6, AN-8)', () => {
  it('the summary has weak spots, rules-based recommendations and quiz averages without rank', () => {
    expectTypeOf<LearningSummary>().toHaveProperty('weakSpots');
    expectTypeOf<LearningSummary>().toHaveProperty('recommendations');
    expectTypeOf<LearningSummary['quizAverages'][number]>().toHaveProperty('cohort');
    expectTypeOf<LearningSummary['quizAverages'][number]>().not.toHaveProperty('rank');
    expectTypeOf<LearningSummary['quizAverages'][number]>().not.toHaveProperty('percentile');
    // An area is named, never given by its colour (the colour is the answer key, R47).
    expectTypeOf<LearningArea>().not.toHaveProperty('color');
    // The area is behind the R47 reveal (DEVCR-AN-1 M3): a nested LearningArea, not loose fields of the recommendation.
    type AreaRecommendation = Extract<LearningSummary['recommendations'][number], { kind: 'model-area' }>;
    expectTypeOf<AreaRecommendation['area']>().toEqualTypeOf<LearningArea>();
    expectTypeOf<AreaRecommendation>().not.toHaveProperty('areaName');
  });

  it('own data shows categories, retention, the objection and the switches; the objection is a single boolean', () => {
    expectTypeOf<LearningData>().toHaveProperty('categories');
    expectTypeOf<LearningData['collection']>().toEqualTypeOf<{
      collect: boolean;
      client: boolean;
      readingTime: boolean;
    }>();
    expect(Object.keys(UpdateMyLearningPreferencesBody.shape)).toEqual(['objection']);
  });
});

describe('R75 teacher aggregates (AN-4, AN-5)', () => {
  it('reach says whether there are enough learners; study impact groups are null under 5', () => {
    expectTypeOf<ChapterReach>().toHaveProperty('sufficient');
    // R91: below 5 learners not even the chapter count (0 included).
    expectTypeOf<ChapterReach['learnerCount']>().toEqualTypeOf<number | null>();
    // Homogeneity (DEVCR-AN-1 M4): a count is withheld when either side has fewer than 5 students.
    expectTypeOf<ChapterReach['subchapters'][number]['completed']>().toEqualTypeOf<number | null>();
    expectTypeOf<ChapterReach['subchapters'][number]['opened']>().toEqualTypeOf<number | null>();
    expectTypeOf<QuizStudyImpact['readers']>().toEqualTypeOf<{ count: number; average: number } | null>();
    expectTypeOf<ModelProblemAreas['areas'][number]['areaName']>().toEqualTypeOf<string | null>();
  });

  it('subgroup averages shown next to individual scores are 5-point bands, never exact (DEVCR-AN-1 R2-M1)', () => {
    const impact = (average: number) => ({
      quizId: 'q-1',
      chapterId: 'ch-1',
      threshold: 0.8,
      readers: { count: 6, average },
      others: null,
    });
    expect(GetQuizStudyImpactResponse.safeParse(impact(70)).success).toBe(true);
    expect(GetQuizStudyImpactResponse.safeParse(impact(73.4)).success).toBe(false);
    expect(GetQuizStudyImpactResponse.safeParse(impact(72)).success).toBe(false);
    const summary = (cohort: number | null) => ({
      chapters: { inProgress: 0, completed: 0 },
      weakSpots: [],
      recommendations: [],
      quizAverages: [{ quizId: 'q-1', quizName: 'Kvíz', own: 81.25, cohort }],
    });
    expect(GetMyLearningSummaryResponse.safeParse(summary(80)).success).toBe(true);
    expect(GetMyLearningSummaryResponse.safeParse(summary(null)).success).toBe(true);
    expect(GetMyLearningSummaryResponse.safeParse(summary(81.2)).success).toBe(false);
  });

  it('the quiz overview gains the item analysis as optional fields until AN-4', () => {
    type Question = QuizResultsOverview['questions'][number];
    expectTypeOf<Question>().toHaveProperty('discrimination');
    expectTypeOf<Question>().toHaveProperty('wrongAnswers');
    expectTypeOf<Question>().toHaveProperty('areaConfusion');
    expectTypeOf<QuizResultsOverview>().toHaveProperty('analysisBasis');
  });
});

describe('R80 research export (AN-9)', () => {
  it('a period and optionally one quiz or chapter; a new operation kind', () => {
    expect(Object.keys(StartLearningExportBody.shape).sort()).toEqual(['chapterId', 'from', 'quizId', 'to']);
    expect(Object.values(OperationKind)).toContain('analytics-export');
  });
});
