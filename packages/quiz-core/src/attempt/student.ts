// The student's shape of a question (R41, S1-S3): built field by field (a whitelist, never a spread of the stored
// question), so the key and anything derived from it (author order of shuffled items, area names) cannot slip
// through, even when the stored object carries more than its type says.
import type { Item } from '../types/index.js';
import { lettersOf, orderedItems } from './plan.js';
import type { AttemptPlan, AttemptSnapshot, SnapshotQuestion, StudentModel, StudentQuestion } from './types.js';

const items = (list: readonly Item[]): Item[] => list.map((i) => ({ itemId: i.itemId, text: i.text }));

export const studentModel = (m: StudentModel): StudentModel => ({
  modelId: m.modelId,
  textureId: m.textureId,
  fileId: m.fileId,
  version: m.version,
  textures: m.textures.map((t) => ({
    textureId: t.textureId,
    textureFileId: t.textureFileId,
    isPrimary: t.isPrimary === true,
  })),
});

export function toStudentQuestion(q: SnapshotQuestion, plan: AttemptPlan, number: number): StudentQuestion {
  const base = { questionId: q.questionId, number, questionText: q.questionText, points: q.points };
  switch (q.type) {
    case 'SINGLE_CHOICE':
    case 'MULTIPLE_CHOICE':
      return { ...base, type: q.type, options: items(q.options) };
    case 'OPEN_TEXT':
      return {
        ...base,
        type: q.type,
        ...(q.placeholder ? { placeholder: q.placeholder } : {}),
        ...(q.requireDiacritics === true ? { requireDiacritics: true } : {}),
      };
    case 'ORDERING':
      return { ...base, type: q.type, items: items(orderedItems(q, plan)) };
    case 'MATCHING':
      return { ...base, type: q.type, leftItems: items(q.leftItems), rightItems: items(orderedItems(q, plan)) };
    case 'TEXTURE_CLICK':
      // R50: the letter and the colour only – never the area's id or name (contract `letters`, additionalProperties false)
      return {
        ...base,
        type: q.type,
        model: studentModel(q.model),
        letters: lettersOf(q, plan).map((l) => ({ letter: l.letter, color: l.color })),
      };
  }
}

/** The questions of the attempt for the student, in quiz order (R41; questions themselves are not shuffled). */
export const toStudentQuestions = (snapshot: AttemptSnapshot, plan: AttemptPlan): StudentQuestion[] =>
  snapshot.questions.map((q, i) => toStudentQuestion(q, plan, i + 1));

/** A whitelist copy of a stored student question (resultView re-copies what it serializes). */
export function copyStudentQuestion(q: StudentQuestion): StudentQuestion {
  const base = { questionId: q.questionId, number: q.number, questionText: q.questionText, points: q.points };
  switch (q.type) {
    case 'SINGLE_CHOICE':
    case 'MULTIPLE_CHOICE':
      return { ...base, type: q.type, options: items(q.options) };
    case 'OPEN_TEXT':
      return {
        ...base,
        type: q.type,
        ...(q.placeholder ? { placeholder: q.placeholder } : {}),
        ...(q.requireDiacritics === true ? { requireDiacritics: true } : {}),
      };
    case 'ORDERING':
      return { ...base, type: q.type, items: items(q.items) };
    case 'MATCHING':
      return { ...base, type: q.type, leftItems: items(q.leftItems), rightItems: items(q.rightItems) };
    case 'TEXTURE_CLICK':
      return {
        ...base,
        type: q.type,
        model: studentModel(q.model),
        letters: q.letters.map((l) => ({ letter: l.letter, color: l.color })),
      };
  }
}
