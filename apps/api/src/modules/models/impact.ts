// MOD-019 (ADR 0007 R63): what a file replacement would break, as a pure decision over the areas of the current and
// the proposed tree. A question or link counts only when it LOSES its target: one that works now and does not with the
// new files. One that is broken already stays in the quiz's Kontrola as it is, and this replacement does not cause it.
//
// Texture ids are the upload ids of the texture files (deriveTextures), and a replacement always uploads new files, so
// today every texture question of a replaced model is TEXTURE_REMOVED (stable ids are the R63 follow-up issue).
import type { ModelQuizUse } from './ports';
import type { ModelAreas } from './public-api';

export type ImpactReason = 'TEXTURE_REMOVED' | 'AREA_REMOVED';

/** model.yaml ModelImpact item of `quizzes`: no question text and no area colour (the answer key, S1). */
export interface QuizImpact {
  readonly quizId: string;
  readonly name: string;
  readonly questions: readonly {
    readonly questionId: string;
    readonly number: number;
    readonly reason: ImpactReason;
  }[];
}

/** model.yaml `maxItems` of both lists. */
export const MAX_IMPACT_ITEMS = 200;

const hasArea = (areas: ModelAreas, textureId: string, color: string): boolean =>
  Object.hasOwn(areas, textureId) && (areas[textureId] ?? []).some((c) => c.toLowerCase() === color.toLowerCase());

/** Why a question that resolves with `before` stops resolving with `after`; null = it does not lose its target. */
export function lostReason(
  before: ModelAreas,
  after: ModelAreas,
  textureId: string,
  color: string,
): ImpactReason | null {
  if (!hasArea(before, textureId, color)) return null;
  if (!Object.hasOwn(after, textureId)) return 'TEXTURE_REMOVED';
  return hasArea(after, textureId, color) ? null : 'AREA_REMOVED';
}

/** The quizzes whose texture questions lose their texture or area, built field by field (no key leaves). */
export function quizImpacts(uses: readonly ModelQuizUse[], before: ModelAreas, after: ModelAreas): QuizImpact[] {
  const out: QuizImpact[] = [];
  for (const use of uses) {
    const questions = use.questions.flatMap((q) => {
      const reason = lostReason(before, after, q.textureId, q.areaColor);
      return reason === null ? [] : [{ questionId: q.questionId, number: q.number, reason }];
    });
    if (questions.length > 0) out.push({ quizId: use.quizId, name: use.name, questions });
    if (out.length >= MAX_IMPACT_ITEMS) break;
  }
  return out;
}
