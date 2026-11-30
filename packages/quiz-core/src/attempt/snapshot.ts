// The attempt's snapshot (R43 #42 minimum, R45-R47): the quiz with its key, the texture areas and model version
// at the start, so later edits of the quiz or the model change neither a running attempt nor its result. A texture
// question whose model, texture or area is gone makes the quiz unstartable (422 QUIZ_NEEDS_REPAIR with findings).
import type { Finding, Item, Question, Quiz } from '../types/index.js';
import { maxScore } from '../validate/index.js';
import type { AttemptSnapshot, ModelRef, SnapshotQuestion } from './types.js';

const items = (list: readonly Item[]): Item[] => list.map((i) => ({ itemId: i.itemId, text: i.text }));

/** Areas one texture question may letter: 26 + 26² + 26³ (letters A…ZZZ, R50). */
export const MAX_AREAS = 18_278;

export type SnapshotResult =
  { readonly ok: true; readonly snapshot: AttemptSnapshot } | { readonly ok: false; readonly findings: Finding[] };

/** Whitelist copy of a stored, valid question (the key included). */
function copyQuestion(
  q: Exclude<Question, { type: 'TEXTURE_CLICK' }>,
): Exclude<SnapshotQuestion, { type: 'TEXTURE_CLICK' }> {
  const base = { questionId: q.questionId, questionText: q.questionText, points: q.points };
  switch (q.type) {
    case 'SINGLE_CHOICE':
      return { ...base, type: q.type, options: items(q.options), key: { correctItemId: q.key.correctItemId } };
    case 'MULTIPLE_CHOICE':
      return { ...base, type: q.type, options: items(q.options), key: { correctItemIds: [...q.key.correctItemIds] } };
    case 'OPEN_TEXT':
      return {
        ...base,
        type: q.type,
        key: { acceptableAnswers: [...q.key.acceptableAnswers], exactMatch: q.key.exactMatch },
      };
    case 'ORDERING':
      return { ...base, type: q.type, items: items(q.items), key: { correctOrder: [...q.key.correctOrder] } };
    case 'MATCHING':
      return {
        ...base,
        type: q.type,
        leftItems: items(q.leftItems),
        rightItems: items(q.rightItems),
        key: { correctMatches: Object.fromEntries(Object.entries(q.key.correctMatches)) },
      };
  }
}

/** `models`: model id → ModelRef for every model of the quiz's texture questions (a missing one = gone). */
export function snapshotForAttempt(quiz: Quiz, models: ReadonlyMap<string, ModelRef>): SnapshotResult {
  const findings: Finding[] = [];
  const questions: SnapshotQuestion[] = [];
  quiz.questions.forEach((q, i) => {
    if (q.type !== 'TEXTURE_CLICK') {
      questions.push(copyQuestion(q));
      return;
    }
    const params = { question: i + 1 };
    const m = models.get(q.modelId);
    const colors = m && Object.hasOwn(m.areas, q.textureId) ? m.areas[q.textureId] : undefined;
    if (!m) return void findings.push({ pointer: `/questions/${i}/modelId`, code: 'MODEL_NOT_FOUND', params });
    if (!colors) return void findings.push({ pointer: `/questions/${i}/textureId`, code: 'TEXTURE_NOT_FOUND', params });
    const areaColors = [...new Set(colors.map((c) => c.toLowerCase()))];
    // AreaLetter has at most 3 letters (contract): A…ZZZ names 18 278 areas.
    if (areaColors.length > MAX_AREAS)
      return void findings.push({
        pointer: `/questions/${i}/textureId`,
        code: 'TEXTURE_TOO_MANY_AREAS',
        params: { ...params, max: MAX_AREAS },
      });
    if (!areaColors.includes(q.key.areaColor))
      return void findings.push({ pointer: `/questions/${i}/key/areaColor`, code: 'AREA_NOT_FOUND', params });
    questions.push({
      questionId: q.questionId,
      type: q.type,
      questionText: q.questionText,
      points: q.points,
      modelId: q.modelId,
      textureId: q.textureId,
      key: { areaColor: q.key.areaColor },
      model: {
        modelId: q.modelId,
        textureId: q.textureId,
        fileId: m.fileId,
        version: m.version,
        textures: m.textures.map((t) => ({
          textureId: t.textureId,
          textureFileId: t.textureFileId,
          isPrimary: t.isPrimary === true,
        })),
      },
      areaColors,
    });
  });
  if (findings.length > 0) return { ok: false, findings };
  return { ok: true, snapshot: { questions, maxScore: maxScore(quiz) } };
}
