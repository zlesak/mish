// The choices of "Moje studium" that need no database: which areas a student missed and what is recommended (AN-031).
import { type LearningArea, type LearningRecommendation, type WeakSpot } from './me';

export const MAX_RECOMMENDATIONS = 20;
/** Model-area recommendations per weak spot: the chapter is the first advice, areas are a few examples, not a list. */
const AREA_RECOMMENDATIONS_PER_QUIZ = 2;

/** common.yaml `Id`: a texture question's key token is the stable id of its area (ADR 0009 R88). */
const AREA_ID = /^[A-Za-z0-9_-]{1,64}$/;

export interface MissedArea {
  modelId: string;
  textureId: string;
  areaId: string;
}

/**
 * The areas the student missed on the texture questions of one result (by stable id): `answers` = what the statement
 * keeps of the questions, `revealed` = the texture questions whose correct answers the caller may see.
 */
export function missedAreas(
  answers: readonly { id: string; o: string; key?: string[] }[],
  revealed: readonly { questionId: string; modelId: string; textureId: string }[],
): MissedArea[] {
  const questions = new Map(revealed.map((q) => [q.questionId, q] as const));
  const list: MissedArea[] = [];
  for (const item of answers) {
    const q = questions.get(item.id);
    const areaId = item.key?.[0];
    if (q === undefined || item.o === 'correct' || areaId === undefined || !AREA_ID.test(areaId)) continue;
    list.push({ modelId: q.modelId, textureId: q.textureId, areaId });
  }
  return list;
}

const areaKey = (a: LearningArea) => `${a.modelId}\u0000${a.areaName}`;

/**
 * One tip per chapter and per area of a model (#316): `weakSpots` is lowest first, so the first weak quiz that brings a
 * chapter or an area is its weakest one; that quiz decides the tip's place and is the `quizId` it carries. Later weak
 * quizzes keep their weak spot (chapter, areas), but do not repeat the tip and so leave the slot to the next one.
 * An area has no stable id in the summary (`LearningArea`), so it is told apart by model and name.
 * The per-quiz cap counts after that: a quiz's areas that already have a tip are left out first, then the next
 * AREA_RECOMMENDATIONS_PER_QUIZ are taken, so a later quiz still gives its own new areas.
 */
export function recommend(weakSpots: readonly WeakSpot[]): LearningRecommendation[] {
  const recommendations: LearningRecommendation[] = [];
  const tipped = new Set<string>();
  const tippedAreas = new Set<string>();
  for (const { quizId, chapterId, chapterName, areas = [] } of weakSpots) {
    if (chapterId !== undefined && chapterName !== undefined && !tipped.has(chapterId)) {
      tipped.add(chapterId);
      recommendations.push({ kind: 'chapter', quizId, chapterId, chapterName });
    }
    for (const area of areas.filter((a) => !tippedAreas.has(areaKey(a))).slice(0, AREA_RECOMMENDATIONS_PER_QUIZ)) {
      tippedAreas.add(areaKey(area));
      recommendations.push({ kind: 'model-area', quizId, area });
    }
  }
  return recommendations.slice(0, MAX_RECOMMENDATIONS);
}
