// The per-quiz overview (#56, ASM-060, ADR 0006 R49): counted from the stored results, not analytics. Pure and
// incremental (one result at a time), so the service can stream a cursor through it without holding every result.

export interface OverviewInput {
  readonly userId: string;
  readonly name: string | null;
  readonly percentage: number;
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
  }[];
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
    this.bands[bandOf(r.percentage)]! += 1;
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
