import type { QuestionInput, QuestionType } from '../types/index.js';

/**
 * A new question as the editor adds it (QZ-023 rewritten by R40): 1 point, open answer with exact match OFF, two
 * empty items for the types with items. `makeId` gives temporary item ids; the server replaces them (R41).
 */
export function newQuestion(type: QuestionType, makeId: () => string): QuestionInput {
  const base = { questionText: '', points: 1 };
  const two = () => [
    { itemId: makeId(), text: '' },
    { itemId: makeId(), text: '' },
  ];
  switch (type) {
    case 'SINGLE_CHOICE':
      return { ...base, type, options: two(), key: {} };
    case 'MULTIPLE_CHOICE':
      return { ...base, type, options: two(), key: { correctItemIds: [] } };
    case 'OPEN_TEXT':
      return { ...base, type, key: { acceptableAnswers: [], exactMatch: false } };
    case 'MATCHING':
      return { ...base, type, leftItems: two(), rightItems: two(), key: { correctMatches: {} } };
    case 'ORDERING':
      return { ...base, type, items: two(), key: { correctOrder: [] } };
    case 'TEXTURE_CLICK':
      return { ...base, type, modelId: '', textureId: '', key: {} };
  }
}
