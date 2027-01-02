// The per-quiz overview (#56, ASM-060, ADR 0006 R49): counted from the stored results of students (#383: the service
// reads only `learner: true`, a staff trial never gets here), not analytics. Pure and incremental (one result at a
// time), so the service can stream a cursor through it without holding every result.
// The question analysis (AN-020…AN-025, first attempt per student) is item-analysis.ts, merged in by `withAnalysis`.
import { passPercentOf, shownPercent } from '@mish/quiz-core';
import { differences, type Wording, type WordingPart } from './wording';
import { analysisKey, type QuestionAnalysis, type WrongAnswer } from './item-analysis';

export interface OverviewInput {
  readonly userId: string;
  readonly name: string | null;
  readonly percentage: number;
  readonly passPercent?: number;
  readonly created: Date;
  readonly missedDueAt?: Date | null;
  readonly items: readonly {
    readonly questionId: string;
    readonly outcome: 'correct' | 'incorrect' | 'unanswered';
    /** ASM-080: which wording the student answered (wording.ts). */
    readonly wording?: string;
    readonly parts?: Wording['parts'];
    readonly question: {
      readonly questionText: string;
      readonly type: string;
      readonly options?: readonly { readonly itemId: string; readonly text: string }[];
      readonly requireDiacritics?: boolean;
    };
  }[];
}

export interface QuizResultsOverview {
  readonly quizId: string;
  readonly quizName: string | null;
  readonly attemptCount: number;
  readonly studentCount: number;
  readonly averagePercentage: number | null;
  /** ASM-095: how many of the results were handed in after the quiz's date. */
  readonly lateCount: number;
  readonly distribution: readonly { fromPercent: number; toPercent: number; count: number }[];
  readonly questions: readonly {
    questionId: string;
    number: number;
    wordingId: string;
    earlierWording: boolean;
    changed?: WordingPart[];
    /** ASM-094: this wording required diacritics. */
    requireDiacritics?: true;
    questionText: string;
    type: string;
    options?: { itemId: string; text: string }[];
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
    /** Only where the question has more wordings: the first attempts this one's analysis is counted over (ASM-080). */
    analysedStudents?: number;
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
      const a = analysis.get(analysisKey(q.questionId, q.wordingId));
      if (a === undefined) return 'analysedStudents' in q ? { ...q, analysedStudents: 0 } : q;
      return {
        ...q,
        ...('analysedStudents' in q ? { analysedStudents: a.analysedStudents } : {}),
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

interface WordingCounts {
  results: number;
  correct: number;
  unanswered: number;
  questionText: string;
  type: string;
  options: { itemId: string; text: string }[] | undefined;
  parts: Wording['parts'] | undefined;
  strict: boolean;
  at: number;
}

/** The quiz's questions now, in its order: id → the wording (wording.ts). */
export type CurrentWordings = ReadonlyMap<string, Wording>;

export class OverviewAccumulator {
  private count = 0;
  private sum = 0;
  private late = 0;
  private readonly students = new Set<string>();
  private readonly bands = new Array<number>(10).fill(0);
  private latest: OverviewInput | null = null;
  /** questionId → wording → its own numbers: an answer is never counted with a wording its student did not see. */
  private readonly perQuestion = new Map<string, Map<string, WordingCounts>>();

  constructor(private readonly quizId: string) {}

  add(r: OverviewInput): void {
    this.count += 1;
    this.sum += r.percentage;
    if (r.missedDueAt) this.late += 1;
    this.students.add(r.userId);
    // The band of the number the result shows (ASM-045), so the two never disagree.
    this.bands[bandOf(shownPercent(r.percentage, passPercentOf(r.passPercent)))]! += 1;
    if (this.latest === null || r.created.getTime() > this.latest.created.getTime()) this.latest = r;
    const seen = new Set<string>();
    for (const item of r.items) {
      if (seen.has(item.questionId)) continue;
      seen.add(item.questionId);
      const wording = item.wording ?? '';
      const wordings = this.perQuestion.get(item.questionId) ?? new Map<string, WordingCounts>();
      const q = wordings.get(wording) ?? {
        results: 0,
        correct: 0,
        unanswered: 0,
        questionText: item.question.questionText,
        type: item.question.type,
        options: undefined,
        parts: item.parts,
        strict: item.question.requireDiacritics === true,
        at: -Infinity,
      };
      q.results += 1;
      // The newest result of the wording: also when it was last seen and in which order its options were.
      if (r.created.getTime() > q.at) {
        q.questionText = item.question.questionText;
        q.type = item.question.type;
        q.options = item.question.options?.map((o) => ({ itemId: o.itemId, text: o.text }));
        q.at = r.created.getTime();
      }
      if (item.outcome === 'correct') q.correct += 1;
      if (item.outcome === 'unanswered') q.unanswered += 1;
      wordings.set(wording, q);
      this.perQuestion.set(item.questionId, wordings);
    }
  }

  /**
   * `current` null = the quiz was deleted: the newest wording of each question stands for it. Questions in the quiz's
   * order (without it that of the latest result), then those only older results had; of one question the current wording
   * first, then the earlier ones, the latest seen first (ASM-080).
   */
  result(current: CurrentWordings | null = null): QuizResultsOverview {
    const latest = (this.latest?.items ?? []).map((i) => i.questionId);
    const order = [...new Set([...(current?.keys() ?? []), ...latest, ...this.perQuestion.keys()])].filter((id) =>
      this.perQuestion.has(id),
    );
    // A question's number in the quiz now; those it no longer has follow its last one.
    const numbers = new Map([...new Set([...(current?.keys() ?? []), ...order])].map((id, i) => [id, i + 1] as const));
    return {
      quizId: this.quizId,
      quizName: this.latest?.name ?? null,
      attemptCount: this.count,
      studentCount: this.students.size,
      averagePercentage: this.count === 0 ? null : this.sum / this.count,
      lateCount: this.late,
      distribution: this.bands.map((count, i) => ({ fromPercent: i * 10, toPercent: (i + 1) * 10, count })),
      questions: order.flatMap((questionId) => {
        const wordings = [...this.perQuestion.get(questionId)!].sort(([, a], [, b]) => b.at - a.at);
        const newest = wordings[0]!;
        const inNow = current?.get(questionId);
        const now = current === null ? newest[0] : inNow?.id;
        // What an earlier wording is compared with: the quiz's question, without the quiz the newest wording.
        const parts = current === null ? newest[1].parts : inNow?.parts;
        wordings.sort(([a], [b]) => Number(b === now) - Number(a === now));
        return wordings.map(([wordingId, q]) => ({
          questionId,
          number: numbers.get(questionId)!,
          wordingId,
          earlierWording: wordingId !== now,
          ...(wordingId !== now && parts && q.parts
            ? { changed: differences({ id: wordingId, parts: q.parts }, { id: now!, parts }) }
            : {}),
          ...(q.strict ? { requireDiacritics: true as const } : {}),
          questionText: q.questionText,
          type: q.type,
          ...(q.options === undefined ? {} : { options: q.options }),
          resultCount: q.results,
          correctShare: q.correct / q.results,
          unansweredShare: q.unanswered / q.results,
          ...(wordings.length > 1 ? { analysedStudents: 0 } : {}),
        }));
      }),
    };
  }
}
