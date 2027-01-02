// Question analysis from the stored results (AN-020…AN-025, R75 1, R77, tier T0: no collection, no new data).
// Pure and deterministic: the same set of results gives the same analysis whatever order they arrive in.
//
// Basis (AN-024): the FIRST attempt of every student (earliest `created`, then the lower attempt number). The attempt
// count and the average of the overview stay counted from all results (ASM-060); only this analysis is first-attempt.
//
// Privacy (R77, "no individual under surveillance"): the collector keeps one compact record per student for the
// duration of one request and the output carries no user id. Free text never leaves the module as typed: it is
// normalised, cut to MAX_TEXT_LENGTH and shown only when MIN_TEXT_STUDENTS different students gave the very same
// text; a text only one student wrote is dropped. Choice answers are option ids (no personal content). Counts are not
// thresholded beyond that because the teacher already sees every individual result of an own quiz (R49); the stricter
// k >= 5 of R77 applies to analytics collected elsewhere (T1/T2), not to this one.
import { normalizeSearchText } from '@mish/content';
import { foldAnswer, withoutInvisible } from '@mish/quiz-core';

export const DISCRIMINATION_MIN_STUDENTS = 10;
export const DISCRIMINATION_GROUP_SHARE = 0.27;
export const MAX_WRONG_ANSWERS = 5;
export const MIN_TEXT_STUDENTS = 2;
/** R73/R75/R77: below this many first attempts in the quiz, no wrong-answer or area detail is given at all. */
export const MIN_DETAIL_STUDENTS = 5;
export const MAX_TEXT_LENGTH = 100;
/** Input guard: a text is cut here before normalising, so one huge answer cannot cost more than a bounded step. */
const MAX_RAW_TEXT = 2_000;

/** What the analysis reads from a result (a projection of ResultDocument; structural so tests need no full document). */
export interface AnalysisAnswer {
  readonly type: string;
  readonly itemId?: string;
  readonly itemIds?: readonly string[];
  readonly text?: string;
  readonly letter?: string;
  /** Other fields of the stored answer are not read. */
  readonly [other: string]: unknown;
}
/** The key in the student's terms (only the parts a wrong choice is measured against). */
export interface AnalysisKey {
  readonly type: string;
  readonly itemId?: string;
  readonly itemIds?: readonly string[];
  readonly [other: string]: unknown;
}

export interface AnalysisItem {
  readonly questionId: string;
  readonly outcome: 'correct' | 'incorrect' | 'unanswered';
  /** ASM-080: which wording the student answered (wording.ts); each is analysed on its own. */
  readonly wording?: string;
  readonly question: {
    readonly type: string;
    readonly requireDiacritics?: boolean;
  };
  readonly answer: AnalysisAnswer | null;
  readonly correctAnswer: AnalysisKey;
  /**
   * Texture questions (GradedItem.textureAreas, server only): the chosen letter's area by stable id, with its name in
   * the attempt's own model version (AN-065, MOD-033).
   */
  readonly textureAreas?: { readonly chosen?: { readonly areaId: string; readonly name: string } | null };
}

export interface AnalysisInput {
  readonly userId: string;
  readonly percentage: number;
  readonly created: Date;
  readonly attemptNumber: number;
  readonly completion: 'submitted' | 'expired';
  readonly items: readonly AnalysisItem[];
}

export interface WrongAnswer {
  readonly kind: 'item' | 'text';
  readonly itemId?: string;
  readonly text?: string;
  readonly count: number;
}
export interface AreaChoice {
  /** The stable id of the chosen area (AN-065): a recolour between versions keeps one row. */
  readonly chosenAreaId: string;
  /** Its name in the newest first attempt that chose it (MOD-033: the name of that attempt's model version). */
  readonly areaName: string;
  readonly count: number;
}
export interface QuestionAnalysis {
  /** Shares of the first results that contain the question, `correct` and `unanswered` (AN-024). */
  readonly correctShare: number;
  readonly unansweredShare: number;
  /** Upper 27 % minus lower 27 % (by percentage) share correct, in [-1, 1]; null below 10 students (AN-020). */
  readonly discrimination: number | null;
  /** Share of first results that expired with this question unanswered (AN-021). */
  readonly timedOutShare: number;
  readonly wrongAnswers: readonly WrongAnswer[];
  /** Texture only: how often each area was chosen (the correct one included), by area id; null for other types. */
  readonly areaConfusion: readonly AreaChoice[] | null;
  /** The first attempts the thresholds were judged over. */
  readonly analysedStudents?: number;
}

/** The key the analysis of one wording of a question is held under. */
export const analysisKey = (questionId: string, wording: string | undefined): string =>
  wording ? `${questionId}\n${wording}` : questionId;

interface CompactItem {
  readonly questionId: string;
  /** `analysisKey` of the question and its wording. */
  readonly key: string;
  readonly type: string;
  readonly correct: boolean;
  readonly unanswered: boolean;
  /** Wrong option ids (once each) or the normalised text, depending on `type`. */
  readonly wrong: readonly string[];
  /** Texture: the chosen area (stable id, name of this attempt's version), else null. */
  readonly area: { readonly areaId: string; readonly name: string } | null;
}
export interface CompactResult {
  readonly userId: string;
  readonly percentage: number;
  readonly created: number;
  readonly attemptNumber: number;
  readonly expired: boolean;
  readonly items: readonly CompactItem[];
}

/**
 * Normalised, cut to MAX_TEXT_LENGTH code points; '' when nothing is left. Where the question required diacritics
 * (ASM-094) the accents stay, and the case where grading counted it: folded away, a wrong answer would read as right.
 */
export function normalizeAnswerText(text: string, strict?: { readonly exact: boolean }): string {
  const raw = text.slice(0, MAX_RAW_TEXT);
  // Invisible characters don't split one wrong answer into several (#739).
  const norm = strict ? foldAnswer(raw, strict.exact).replace(/\s+/g, ' ') : normalizeSearchText(withoutInvisible(raw));
  return Array.from(norm).slice(0, MAX_TEXT_LENGTH).join('').trimEnd();
}

function compact(item: AnalysisItem): CompactItem {
  const type = item.question.type;
  const a = item.answer;
  const base = {
    questionId: item.questionId,
    key: analysisKey(item.questionId, item.wording),
    type,
    correct: item.outcome === 'correct',
    unanswered: item.outcome === 'unanswered',
  };
  let wrong: string[] = [];
  let area: CompactItem['area'] = null;
  if (item.outcome === 'incorrect' && a !== null) {
    const key = item.correctAnswer;
    if (type === 'SINGLE_CHOICE' && a.type === 'SINGLE_CHOICE' && a.itemId !== undefined) {
      if (a.itemId !== key.itemId) wrong = [a.itemId];
    } else if (type === 'MULTIPLE_CHOICE' && a.type === 'MULTIPLE_CHOICE' && Array.isArray(a.itemIds)) {
      const ok = new Set(key.itemIds ?? []);
      wrong = [...new Set(a.itemIds)].filter((id) => !ok.has(id));
    } else if (type === 'OPEN_TEXT' && a.type === 'OPEN_TEXT' && typeof a.text === 'string') {
      const strict = item.question.requireDiacritics === true ? { exact: key['exactMatch'] === true } : undefined;
      const text = normalizeAnswerText(a.text, strict);
      if (text !== '') wrong = [text];
    }
  }
  // The matrix counts every answered texture question (the correct pick too), by the chosen area's stable id (AN-065).
  const chosen = item.textureAreas?.chosen;
  if (type === 'TEXTURE_CLICK' && a !== null && a.type === 'TEXTURE_CLICK' && chosen != null) {
    if (typeof chosen.areaId === 'string' && typeof chosen.name === 'string')
      area = { areaId: chosen.areaId, name: chosen.name };
  }
  return { ...base, wrong, area };
}

/**
 * Keeps one compact record per student: the first attempt. Feed it from a cursor, one result at a time; memory is
 * bounded by students x questions of one quiz and holds no personal data beyond the id used for ordering/deduping.
 */
export class FirstAttemptCollector {
  private readonly first = new Map<string, CompactResult>();
  /** questionId → the keys of its wordings in any result, repeated attempts too: whether it is split (ASM-080). */
  readonly wordings = new Map<string, Set<string>>();

  add(r: AnalysisInput): void {
    for (const i of r.items) {
      const keys = this.wordings.get(i.questionId) ?? new Set<string>();
      this.wordings.set(i.questionId, keys.add(analysisKey(i.questionId, i.wording)));
    }
    const created = r.created.getTime();
    const held = this.first.get(r.userId);
    if (
      held !== undefined &&
      (held.created < created || (held.created === created && held.attemptNumber <= r.attemptNumber))
    ) {
      return;
    }
    const seen = new Set<string>();
    const items: CompactItem[] = [];
    for (const item of r.items) {
      if (seen.has(item.questionId)) continue;
      seen.add(item.questionId);
      items.push(compact(item));
    }
    this.first.set(r.userId, {
      userId: r.userId,
      percentage: r.percentage,
      created,
      attemptNumber: r.attemptNumber,
      expired: r.completion === 'expired',
      items,
    });
  }

  /** Students with a first attempt. */
  get size(): number {
    return this.first.size;
  }

  /** Deterministic order: best first, ties by user id (only an ordering key, never output). */
  sorted(): CompactResult[] {
    return [...this.first.values()].sort(
      (a, b) => b.percentage - a.percentage || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0),
    );
  }
}

const pick = (x: { name: string; at: number; user: string }) => ({ name: x.name, at: x.at, user: x.user });

const byCountThenKey = (a: [string, number], b: [string, number]) =>
  b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

/** True when the attempt `r` is newer than `cur`, ties by user id. */
const later = (r: CompactResult, cur: { at: number; user: string } | undefined) =>
  cur === undefined || r.created > cur.at || (r.created === cur.at && r.userId > cur.user);

/** What is counted of one question, before it is shaped into its analysis. */
export interface QuestionCounts {
  /** The type of this wording. */
  type: string;
  /** The first attempts this wording is analysed over, and whether they are enough for the discrimination. */
  students?: number;
  enough?: boolean;
  results: number;
  correct: number;
  unanswered: number;
  timedOut: number;
  up: { n: number; ok: number };
  low: { n: number; ok: number };
  wrong: Map<string, number>;
  /** Area id → count and the name of the newest first attempt that chose it. */
  areas: Map<string, { count: number; name: string; at: number; user: string }>;
}

export interface AnalysisCounts {
  /** Enough students for the discrimination (AN-020). */
  readonly enough: boolean;
  readonly questions: ReadonlyMap<string, QuestionCounts>;
}

const noCounts = (type: string): QuestionCounts => ({
  type,
  results: 0,
  correct: 0,
  unanswered: 0,
  timedOut: 0,
  up: { n: 0, ok: 0 },
  low: { n: 0, ok: 0 },
  wrong: new Map(),
  areas: new Map(),
});

function countDetail(a: QuestionCounts, i: CompactItem, r: CompactResult): void {
  for (const w of i.wrong) a.wrong.set(w, (a.wrong.get(w) ?? 0) + 1);
  if (i.area !== null) {
    const cur = a.areas.get(i.area.areaId);
    const named = later(r, cur) ? { name: i.area.name, at: r.created, user: r.userId } : cur!;
    a.areas.set(i.area.areaId, { count: (cur?.count ?? 0) + 1, ...pick(named) });
  }
}

/**
 * For every wording the students it is analysed over (ASM-080): a question with one wording keeps everybody, as the
 * thresholds of AN-020…AN-023 say; a split one (`wordings`, of all results) counts only the first attempts that
 * contained this very wording.
 */
function populations(
  results: readonly CompactResult[],
  wordings: ReadonlyMap<string, ReadonlySet<string>>,
): (key: string, questionId: string) => readonly CompactResult[] {
  return (key, questionId) =>
    (wordings.get(questionId)?.size ?? 0) > 1 ? results.filter((r) => r.items.some((i) => i.key === key)) : results;
}

/** The counting phase, over the first attempts in the collector's order: best first. */
export function countQuestions(
  results: readonly CompactResult[],
  wordings: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): AnalysisCounts {
  const populationOf = populations(results, wordings);
  const groups = (population: readonly CompactResult[]) => {
    const n = population.length;
    const g = Math.max(1, Math.round(n * DISCRIMINATION_GROUP_SHARE));
    const enough = n >= DISCRIMINATION_MIN_STUDENTS;
    return {
      n,
      upper: new Set(enough ? population.slice(0, g) : []),
      lower: new Set(enough ? population.slice(n - g) : []),
      enough,
    };
  };
  const everybody = groups(results);

  const questions = new Map<string, QuestionCounts>();
  const held = new Map<string, ReturnType<typeof groups>>();
  for (const r of results) {
    for (const i of r.items) {
      let a = questions.get(i.key);
      let group = held.get(i.key);
      if (a === undefined || group === undefined) {
        const population = populationOf(i.key, i.questionId);
        group = population === results ? everybody : groups(population);
        a = { ...noCounts(i.type), students: group.n, enough: group.enough };
        questions.set(i.key, a);
        held.set(i.key, group);
      }
      a.results += 1;
      if (i.correct) a.correct += 1;
      if (i.unanswered) a.unanswered += 1;
      if (r.expired && i.unanswered) a.timedOut += 1;
      const half = group.upper.has(r) ? a.up : group.lower.has(r) ? a.low : null;
      if (half !== null) {
        half.n += 1;
        if (i.correct) half.ok += 1;
      }
      if (group.n >= MIN_DETAIL_STUDENTS) countDetail(a, i, r);
    }
  }
  return { enough: results.length >= DISCRIMINATION_MIN_STUDENTS, questions };
}

function shapeQuestion(a: QuestionCounts, enough: boolean): QuestionAnalysis {
  const type = a.type;
  const wrongAnswers: WrongAnswer[] = [...a.wrong]
    .filter(([, count]) => type !== 'OPEN_TEXT' || count >= MIN_TEXT_STUDENTS)
    .sort(byCountThenKey)
    .slice(0, MAX_WRONG_ANSWERS)
    .map(([key, count]) =>
      type === 'OPEN_TEXT' ? { kind: 'text', text: key, count } : { kind: 'item', itemId: key, count },
    );
  return {
    correctShare: a.correct / a.results,
    unansweredShare: a.unanswered / a.results,
    discrimination: (a.enough ?? enough) && a.up.n > 0 && a.low.n > 0 ? a.up.ok / a.up.n - a.low.ok / a.low.n : null,
    timedOutShare: a.timedOut / a.results,
    wrongAnswers,
    ...(a.students === undefined ? {} : { analysedStudents: a.students }),
    areaConfusion:
      type === 'TEXTURE_CLICK'
        ? [...a.areas]
            .map(([id, x]) => [id, x.count, x.name] as const)
            .sort((p, q) => byCountThenKey([p[0], p[1]], [q[0], q[1]]))
            .map(([chosenAreaId, count, areaName]) => ({ chosenAreaId, areaName, count }))
        : null,
  };
}

/** The shaping phase: the shares and the capped lists of every counted question. */
export function shapeAnalysis({ enough, questions }: AnalysisCounts): Map<string, QuestionAnalysis> {
  return new Map([...questions].map(([key, a]) => [key, shapeQuestion(a, enough)]));
}

export function analyseQuestions(collector: FirstAttemptCollector): Map<string, QuestionAnalysis> {
  return shapeAnalysis(countQuestions(collector.sorted(), collector.wordings));
}
