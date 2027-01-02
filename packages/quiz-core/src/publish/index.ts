// References of texture questions and the publish check (R43, #46, #79). The module reads the refs from
// ModelsPublicApi (`getPublishedModels`, `getAreas`) and ChaptersPublicApi; this is the pure decision:
// - save: the model exists and has the texture (QZ-024 rewritten by R43);
// - publish: additionally the model is published (MODEL_NOT_PUBLISHED) and the key's area (stable `areaId`, QZ-048)
//   is one of the texture's areas (AREA_NOT_FOUND), the chapter still exists, and the quiz is valid.
import { validateQuiz } from '../validate/index.js';
import type { Finding, Quiz } from '../types/index.js';

/** An area of a texture as the checks and the snapshot need it (= model.yaml `TextureArea`, ADR 0009 R88). */
export interface ModelArea {
  readonly areaId: string;
  /** `#rrggbb`, lower case. */
  readonly color: string;
  readonly name: string;
}

/** One model as the check needs it: publication and its areas (texture id → areas, = ModelAreas of `models`). */
export interface ModelCheckRef {
  readonly published: boolean;
  readonly areas: Readonly<Record<string, readonly ModelArea[]>>;
}

export interface QuizRefs {
  /** Models the quiz refers to; a missing entry = the model does not exist. */
  readonly models: ReadonlyMap<string, ModelCheckRef>;
  /** Whether `quiz.chapterId` exists (ignored when the quiz has no chapter). */
  readonly chapterExists?: boolean;
}

/** Findings about the models, textures and areas of texture questions. */
export function checkQuizRefs(quiz: Quiz, refs: QuizRefs, mode: 'save' | 'publish'): Finding[] {
  const out: Finding[] = [];
  quiz.questions.forEach((q, i) => {
    if (q.type !== 'TEXTURE_CLICK') return;
    const base = `/questions/${i}`;
    const params = { question: i + 1 };
    // What a draft has not chosen yet is no reference (QZ-070); validateQuiz says that it is missing.
    if (q.modelId === '') return;
    const model = refs.models.get(q.modelId);
    if (!model) return void out.push({ pointer: `${base}/modelId`, code: 'MODEL_NOT_FOUND', params });
    if (q.textureId !== '' && !Object.hasOwn(model.areas, q.textureId))
      return void out.push({ pointer: `${base}/textureId`, code: 'TEXTURE_NOT_FOUND', params });
    if (mode === 'save') return;
    if (!model.published) out.push({ pointer: `${base}/modelId`, code: 'MODEL_NOT_PUBLISHED', params });
    // QZ-048: the key's area must still exist (by stable id) in the texture's current areas
    const areas = model.areas[q.textureId] ?? [];
    if (q.textureId !== '' && q.key.areaId !== '' && !areas.some((a) => a.areaId === q.key.areaId))
      out.push({ pointer: `${base}/key/areaId`, code: 'AREA_NOT_FOUND', params });
  });
  return out;
}

/** Everything that blocks publishing (R43, #58): validation, chapter, model publication and areas. */
export function checkQuizForPublish(quiz: Quiz, refs: QuizRefs): Finding[] {
  const invalid = validateQuiz(quiz);
  if (invalid.length > 0) return invalid;
  const out: Finding[] = [];
  if (quiz.chapterId !== null && refs.chapterExists !== true)
    out.push({ pointer: '/chapterId', code: 'CHAPTER_NOT_FOUND' });
  return [...out, ...checkQuizRefs(quiz, refs, 'publish')];
}

/** Model ids of the texture questions, distinct, in question order (QuizModelsChanged, R27/R43); none not chosen yet. */
export const quizModelIds = (quiz: Quiz): string[] => [
  ...new Set(quiz.questions.flatMap((q) => (q.type === 'TEXTURE_CLICK' && q.modelId !== '' ? [q.modelId] : []))),
];
