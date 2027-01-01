import type { Db } from 'mongodb';
import { PASS_PERCENT_DEFAULT } from '@mish/quiz-core';
import type { Principal } from '@mish/service-kit';
import type { StudentAnalyticsSources } from './me-sources';
import { STATEMENTS_COLLECTION } from './statements';
import { percentBand } from './study-impact';

/** AN-033: the average of a quiz is shown only when at least this many students have a result of it. */
export const COHORT_MIN_STUDENTS = 5;
/** The contract's bounds (`LearningSummary`): quizzes looked at, weak spots, recommendations, areas per weak spot. */
export const MAX_QUIZZES = 50;
export const MAX_WEAK_SPOTS = 20;
export const MAX_RECOMMENDATIONS = 20;
export const MAX_AREAS = 10;
/** Model-area recommendations per weak spot: the chapter is the first advice, areas are a few examples, not a list. */
const AREA_RECOMMENDATIONS_PER_QUIZ = 2;

/** common.yaml `Id`: a texture question's key token is the stable id of its area (ADR 0009 R88). */
const AREA_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface LearningArea {
  modelId: string;
  modelName: string;
  areaName: string;
}
export interface WeakSpot {
  quizId: string;
  quizName: string;
  percentage: number;
  /** The limit the result was judged by (ASM-075). */
  passPercent: number;
  chapterId?: string;
  chapterName?: string;
  areas?: LearningArea[];
}
export type LearningRecommendation =
  | { kind: 'chapter'; quizId: string; chapterId: string; chapterName: string }
  | { kind: 'model-area'; quizId: string; area: LearningArea };
export interface QuizAverage {
  quizId: string;
  quizName: string;
  own: number;
  /** The limit of that result (ASM-075), for the rounding of `own`. */
  passPercent: number;
  cohort: number | null;
}
export interface LearningSummary {
  chapters: { inProgress: number; completed: number };
  weakSpots: WeakSpot[];
  recommendations: LearningRecommendation[];
  quizAverages: QuizAverage[];
}

interface LastResult {
  _id: string; // quizId
  score: number;
  attempt: number | null;
  q: { id: string; o: string; key?: string[] }[] | null;
}

/** The percentage of a result to two decimals, so the rule (AN-031) and the number shown agree. */
const percentOf = (score: number): number => Math.round(score * 10_000) / 100;
/** That of a result known as failed: cut, not rounded, so 59.996 % never reads as the 60 % it did not reach. */
const failedPercentOf = (score: number): number => Math.floor(score * 10_000 + 1e-6) / 100;

/**
 * The student's own last result of every quiz they finished, newest first (at most MAX_QUIZZES). `k` is the pseudonym the
 * caller derived from their own token; nothing else selects the records (AN-030).
 */
async function lastResults(db: Db, k: string): Promise<LastResult[]> {
  return db
    .collection(STATEMENTS_COLLECTION)
    .aggregate<LastResult>([
      { $match: { k, v: 'completed', 'o.t': 'quiz', 'c.src': 'server' } },
      { $sort: { ts: -1 } },
      {
        $group: {
          _id: '$c.quizId',
          ts: { $first: '$ts' },
          score: { $first: '$r.score' },
          attempt: { $first: '$c.attempt' },
          q: { $first: '$r.q' },
        },
      },
      { $match: { _id: { $ne: null }, score: { $type: 'number' } } },
      { $sort: { ts: -1 } },
      { $limit: MAX_QUIZZES },
    ])
    .toArray();
}

/**
 * Per quiz: how many students have a result and the mean of their last results (0..1), without the learners in
 * `excluded` (objection, AN-052). Server-side, over all students; the caller turns it into a band or nothing (AN-033).
 */
async function cohorts(
  db: Db,
  quizIds: readonly string[],
  excluded: readonly string[],
): Promise<Map<string, { n: number; mean: number }>> {
  if (quizIds.length === 0) return new Map();
  const rows = await db
    .collection(STATEMENTS_COLLECTION)
    .aggregate<{ _id: string; n: number; mean: number }>([
      {
        $match: {
          'c.quizId': { $in: [...quizIds] },
          v: 'completed',
          'o.t': 'quiz',
          'c.src': 'server',
          ...(excluded.length > 0 ? { k: { $nin: [...excluded] } } : {}),
        },
      },
      // Only what is needed travels through the sort: a statement carries up to 200 question results.
      { $project: { k: 1, 'c.quizId': 1, 'r.score': 1, ts: 1 } },
      { $sort: { ts: -1 } },
      { $group: { _id: { quiz: '$c.quizId', k: '$k' }, score: { $first: '$r.score' } } },
      { $match: { score: { $type: 'number' } } },
      { $group: { _id: '$_id.quiz', n: { $sum: 1 }, mean: { $avg: '$score' } } },
    ])
    .toArray();
  return new Map(rows.map((r) => [r._id, { n: r.n, mean: r.mean }]));
}

/**
 * "Moje studium" (AN-6, R76): the caller's own summary. `k` is the caller's pseudonym (from their token, AN-030): the only
 * records read for the student are theirs. Rules, all of them pure choices over what the sources and the statements
 * say, no model (R76):
 *  - AN-031 weak spot = the last result of a quiz did not pass its attempt's limit (ASM-075), lowest first; a chapter is recommended once, for its
 *    weakest quiz, and so is an area of a model (#316);
 *  - AN-032 an area is named, and a "view area Y in model Z" recommendation made, ONLY for a result the caller may see
 *    the correct answers of (the sources decide that with the rule of the result itself, R47); otherwise only the
 *    chapter is recommended, because an area name is the answer key in the student's words;
 *  - AN-033 the average of a quiz is shown only when at least 5 students have a result, as a 5-point band, never a rank
 *    or a percentile; students with an objection do not count (AN-052).
 * A chapter is named only when the caller may read it now (D7); a quiz that is gone is left out.
 */
export async function myLearningSummary(
  db: Db,
  k: string,
  principal: Principal,
  sources: StudentAnalyticsSources,
  excluded: readonly string[],
): Promise<LearningSummary> {
  const [chapters, results] = await Promise.all([sources.readingCounts(principal), lastResults(db, k)]);
  const quizzes = await sources.quizzes(results.map((r) => r._id));
  const existing = results.filter((r) => quizzes.has(r._id));

  // Each result is judged by the limit of its own attempt; one without a stored result as stored without a limit.
  const verdicts = await sources.passedResults(
    principal,
    existing.flatMap((r) => (r.attempt === null ? [] : [{ quizId: r._id, attempt: r.attempt }])),
  );
  const passPercent = (r: LastResult) => verdicts.get(r._id)?.passPercent ?? PASS_PERCENT_DEFAULT;
  const shownPercent = (r: LastResult) =>
    (verdicts.get(r._id)?.passed === false ? failedPercentOf : percentOf)(r.score);

  const cohort = await cohorts(
    db,
    existing.map((r) => r._id),
    excluded,
  );
  const quizAverages: QuizAverage[] = existing.map((r) => {
    const c = cohort.get(r._id);
    return {
      quizId: r._id,
      quizName: quizzes.get(r._id)!.name,
      own: shownPercent(r),
      passPercent: passPercent(r),
      cohort: c !== undefined && c.n >= COHORT_MIN_STUDENTS ? percentBand(c.mean * 100) : null,
    };
  });

  const weak = existing
    .map((r) => ({ r, percentage: shownPercent(r) }))
    .filter((w) => !(verdicts.get(w.r._id)?.passed ?? w.percentage >= PASS_PERCENT_DEFAULT))
    .sort((a, b) => a.percentage - b.percentage || (a.r._id < b.r._id ? -1 : 1))
    .slice(0, MAX_WEAK_SPOTS);

  const chapterIds = [...new Set(weak.flatMap((w) => quizzes.get(w.r._id)!.chapterId ?? []))];
  const readable =
    chapterIds.length === 0 ? new Map<string, string>() : await sources.readableChapters(principal, chapterIds);
  const revealed = await sources.revealedTextureQuestions(
    principal,
    weak.flatMap((w) => (w.r.attempt === null ? [] : [{ quizId: w.r._id, attempt: w.r.attempt }])),
  );

  // The areas the student missed on texture questions (by stable id), then named through the model's current areas:
  // only for revealed results.
  const missed = new Map<string, { modelId: string; textureId: string; areaId: string }[]>();
  for (const w of weak) {
    const questions = new Map((revealed.get(w.r._id) ?? []).map((q) => [q.questionId, q] as const));
    const list: { modelId: string; textureId: string; areaId: string }[] = [];
    for (const item of w.r.q ?? []) {
      const q = questions.get(item.id);
      const areaId = item.key?.[0];
      if (q === undefined || item.o === 'correct' || areaId === undefined || !AREA_ID.test(areaId)) continue;
      list.push({ modelId: q.modelId, textureId: q.textureId, areaId });
    }
    if (list.length > 0) missed.set(w.r._id, list);
  }
  const namesCache = new Map<string, ReadonlyMap<string, string> | null>();
  const namesOf = async (modelId: string, textureId: string) => {
    const id = `${modelId}\u0000${textureId}`;
    if (!namesCache.has(id)) namesCache.set(id, await sources.areaNames(modelId, textureId));
    return namesCache.get(id)!;
  };
  const modelNames = await sources.modelNames([...new Set([...missed.values()].flat().map((m) => m.modelId))]);
  const areasOf = async (quizId: string): Promise<LearningArea[]> => {
    const out: LearningArea[] = [];
    const seen = new Set<string>();
    for (const m of missed.get(quizId) ?? []) {
      const areaName = (await namesOf(m.modelId, m.textureId))?.get(m.areaId);
      const modelName = modelNames.get(m.modelId);
      // An area the model no longer has, or a model without a name, is not guessed at: it is left out.
      if (areaName === undefined || modelName === undefined) continue;
      const dedupe = `${m.modelId}\u0000${areaName}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);
      out.push({ modelId: m.modelId, modelName, areaName });
      if (out.length === MAX_AREAS) break;
    }
    return out;
  };

  const weakSpots: WeakSpot[] = [];
  const recommendations: LearningRecommendation[] = [];
  // One tip per chapter and per area of a model (#316): `weak` is lowest first, so the first weak quiz that brings a
  // chapter or an area is its weakest one; that quiz decides the tip's place and is the `quizId` it carries. Later weak
  // quizzes keep their weak spot (chapter, areas), but do not repeat the tip and so leave the slot to the next one.
  // An area has no stable id in the summary (`LearningArea`), so it is told apart by model and name, as in `areasOf`.
  // The per-quiz cap counts after that: a quiz's areas that already have a tip are left out first, then the next
  // AREA_RECOMMENDATIONS_PER_QUIZ are taken, so a later quiz still gives its own new areas.
  const tipped = new Set<string>();
  const tippedAreas = new Set<string>();
  for (const w of weak) {
    const quiz = quizzes.get(w.r._id)!;
    const chapterName = quiz.chapterId === null ? undefined : readable.get(quiz.chapterId);
    const areas = await areasOf(w.r._id);
    weakSpots.push({
      quizId: w.r._id,
      quizName: quiz.name,
      percentage: w.percentage,
      passPercent: passPercent(w.r),
      ...(quiz.chapterId !== null && chapterName !== undefined ? { chapterId: quiz.chapterId, chapterName } : {}),
      ...(areas.length > 0 ? { areas } : {}),
    });
    if (quiz.chapterId !== null && chapterName !== undefined && !tipped.has(quiz.chapterId)) {
      tipped.add(quiz.chapterId);
      recommendations.push({ kind: 'chapter', quizId: w.r._id, chapterId: quiz.chapterId, chapterName });
    }
    const areaId = (a: LearningArea) => `${a.modelId}\u0000${a.areaName}`;
    for (const area of areas.filter((a) => !tippedAreas.has(areaId(a))).slice(0, AREA_RECOMMENDATIONS_PER_QUIZ)) {
      tippedAreas.add(areaId(area));
      recommendations.push({ kind: 'model-area', quizId: w.r._id, area });
    }
  }
  return {
    chapters: { inProgress: chapters.inProgress, completed: chapters.completed },
    weakSpots,
    recommendations: recommendations.slice(0, MAX_RECOMMENDATIONS),
    quizAverages,
  };
}
