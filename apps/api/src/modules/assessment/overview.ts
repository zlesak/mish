// The per-quiz overview (#56, ASM-060, ADR 0006 R49): counted from the stored results of students (#383: the service
// reads only `learner: true`, a staff trial never gets here), not analytics. Pure and incremental (one result at a
// time), so the service can stream a cursor through it without holding every result.
// The question analysis (AN-020…AN-025, first attempt per student) is item-analysis.ts, merged in by `withAnalysis`.
import { passPercentOf, shownPercent } from '@mish/quiz-core';
import type { QuestionAnalysis, WrongAnswer } from './item-analysis';

export interface OverviewInput {
  readonly userId: string;
  readonly name: string | null;
  readonly percentage: number;
  readonly passPercent?: number;
  readonly created: Date;
  readonly items: readonly {
    readonly questionId: string;
    readonly outcome: 'correct' | 'incorrect' | 'unanswered';
    readonly question: { readonly questionText: string; readonly type: string };
  }[];
}

export interface QuizResultsOverview {
  readonly quizId: string;
  readonly quizName: string | null;
  readonly attemptCount: number;
  readonly studentCount: number;
  readonly averagePercentage: number | null;
  readonly distribution: readonly { fromPercent: number; toPercent: number; count: number }[];
  readonly questions: readonly {
    questionId: string;
    questionText: string;
    type: string;
    resultCount: number;
    correctShare: number;
    unansweredShare: number;
    /** Question analysis (AN-020…AN-024); all six absent when no student's first attempt contains the question. */
    firstCorrectShare?: number;
    firstUnansweredShare?: number;
    discrimination?: number | null;
    timedOutShare?: number;
    wrongAnswers?: readonly WrongAnswer[];
    areaConfusion?: readonly { chosenAreaId: string; areaName: string | null; count: number }[] | null;
  }[];
  /** Present with the analysis (AN-024): what the analysis fields are computed from. */
  readonly analysisBasis?: 'first-attempt';
}

/**
 * Adds the question analysis to the overview (AN-024): counts, average and the shares of the overview stay from all
 * students' results; the analysis fields come from the first attempt of every student. The confusion matrix is keyed
 * by the stable area id and names each area as the attempts' own model version did (AN-065, MOD-033), not the current
 * model.
 */
export function withAnalysis(
  overview: QuizResultsOverview,
  analysis: ReadonlyMap<string, QuestionAnalysis>,
): QuizResultsOverview {
  return {
    ...overview,
    analysisBasis: 'first-attempt',
    questions: overview.questions.map((q) => {
      const a = analysis.get(q.questionId);
      if (a === undefined) return q;
      return {
        ...q,
        firstCorrectShare: a.correctShare,
        firstUnansweredShare: a.unansweredShare,
        discrimination: a.discrimination,
        timedOutShare: a.timedOutShare,
        wrongAnswers: a.wrongAnswers,
        areaConfusion:
          a.areaConfusion === null
            ? null
            : a.areaConfusion.map((c) => ({ chosenAreaId: c.chosenAreaId, areaName: c.areaName, count: c.count })),
      };
    }),
  };
}

/** 0–10, 10–20, …, 90–100; the upper bound belongs to the next band, only 100 stays in the last one. */
export function bandOf(percentage: number): number {
  return Math.min(9, Math.max(0, Math.floor(percentage / 10)));
}

export class OverviewAccumulator {
  private count = 0;
  private sum = 0;
  private readonly students = new Set<string>();
  private readonly bands = new Array<number>(10).fill(0);
  private latest: OverviewInput | null = null;
  private readonly perQuestion = new Map<
    string,
    { results: number; correct: number; unanswered: number; questionText: string; type: string; at: number }
  >();

  constructor(private readonly quizId: string) {}

  add(r: OverviewInput): void {
    this.count += 1;
    this.sum += r.percentage;
    this.students.add(r.userId);
    // The band of the number the result shows (ASM-045), so the two never disagree.
    this.bands[bandOf(shownPercent(r.percentage, passPercentOf(r.passPercent)))]! += 1;
    if (this.latest === null || r.created.getTime() > this.latest.created.getTime()) this.latest = r;
    const seen = new Set<string>();
    for (const item of r.items) {
      if (seen.has(item.questionId)) continue;
      seen.add(item.questionId);
      const q = this.perQuestion.get(item.questionId) ?? {
        results: 0,
        correct: 0,
        unanswered: 0,
        questionText: item.question.questionText,
        type: item.question.type,
        at: -Infinity,
      };
      q.results += 1;
      // The text of the newest result that has the question (questions are edited between attempts).
      if (r.created.getTime() > q.at) {
        q.questionText = item.question.questionText;
        q.type = item.question.type;
        q.at = r.created.getTime();
      }
      if (item.outcome === 'correct') q.correct += 1;
      if (item.outcome === 'unanswered') q.unanswered += 1;
      this.perQuestion.set(item.questionId, q);
    }
  }

  result(): QuizResultsOverview {
    // Questions in the order of the latest result (what the quiz looks like now), then those only older results had.
    const order = [...new Set((this.latest?.items ?? []).map((i) => i.questionId))];
    for (const id of this.perQuestion.keys()) if (!order.includes(id)) order.push(id);
    return {
      quizId: this.quizId,
      quizName: this.latest?.name ?? null,
      attemptCount: this.count,
      studentCount: this.students.size,
      averagePercentage: this.count === 0 ? null : this.sum / this.count,
      distribution: this.bands.map((count, i) => ({ fromPercent: i * 10, toPercent: (i + 1) * 10, count })),
      questions: order.map((questionId) => {
        const q = this.perQuestion.get(questionId)!;
        return {
          questionId,
          questionText: q.questionText,
          type: q.type,
          resultCount: q.results,
          correctShare: q.correct / q.results,
          unansweredShare: q.unanswered / q.results,
        };
      }),
    };
  }
}
