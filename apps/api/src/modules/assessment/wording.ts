// Which wording of a question an answer was given to (ASM-080, #1059). Two results share it only when the student saw
// the same question and the same answer was right: type, text, hint, the offered items and the key. The options of a
// choice are never shuffled (R41), so their order counts; ordering and matching items do not depend on an order.
// Points, the order of questions and the model's version do not count.
import { createHash } from 'node:crypto';
import { foldAnswer, type CorrectAnswer, type Item, type Question } from '@mish/quiz-core';
import type { StudentQuestion } from '@mish/quiz-core/attempt';
import type { GradedItem } from '@mish/quiz-core/grading';

const inOrder = (list: readonly Item[] | undefined) => (list ?? []).map((i) => [i.itemId, i.text] as const);
const byId = (list: readonly Item[] | undefined) =>
  (list ?? []).map((i) => [i.itemId, i.text] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
const sorted = (list: readonly string[] | undefined) => [...(list ?? [])].sort();
const pairs = (map: Readonly<Record<string, string>> | undefined) =>
  Object.entries(map ?? {}).sort(([a], [b]) => (a < b ? -1 : 1));
/** The accepted answers as grading compares them: another writing of the same answer changes nothing. */
const accepted = (list: readonly string[] | undefined, exact: boolean) =>
  sorted([...new Set((list ?? []).map((s) => foldAnswer(s, exact)))]);

const idOf = (parts: readonly unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('base64url').slice(0, 16);

/** Of a stored result item: the question as the student saw it and the key it was graded by. */
export function wordingOfResult(item: {
  readonly question: StudentQuestion;
  readonly correctAnswer: CorrectAnswer;
  readonly textureAreas?: GradedItem['textureAreas'];
}): string {
  const q = item.question;
  const key = item.correctAnswer;
  const head = [q.type, q.questionText];
  switch (q.type) {
    case 'SINGLE_CHOICE':
      return idOf([...head, inOrder(q.options), key.type === 'SINGLE_CHOICE' ? key.itemId : null]);
    case 'MULTIPLE_CHOICE':
      return idOf([...head, inOrder(q.options), sorted(key.type === 'MULTIPLE_CHOICE' ? key.itemIds : [])]);
    case 'OPEN_TEXT': {
      const k = key.type === 'OPEN_TEXT' ? key : undefined;
      const exact = k?.exactMatch === true;
      return idOf([...head, q.placeholder ?? '', exact, accepted(k?.acceptableAnswers, exact)]);
    }
    case 'ORDERING':
      return idOf([...head, byId(q.items), key.type === 'ORDERING' ? key.order : []]);
    case 'MATCHING':
      return idOf([...head, byId(q.leftItems), byId(q.rightItems), pairs(key.type === 'MATCHING' ? key.matches : {})]);
    // The attempt letters the areas anew each time: the key is the area's stable id.
    case 'TEXTURE_CLICK':
      return idOf([...head, q.model?.modelId, q.model?.textureId, item.textureAreas?.correct?.areaId ?? null]);
  }
}

/** The same of the quiz's question now; a draft may hold an unfinished one, which matches nothing a student saw. */
export function wordingOfQuestion(q: Question): string {
  const head = [q.type, q.questionText];
  switch (q.type) {
    case 'SINGLE_CHOICE':
      return idOf([...head, inOrder(q.options), q.key?.correctItemId]);
    case 'MULTIPLE_CHOICE':
      return idOf([...head, inOrder(q.options), sorted(q.key?.correctItemIds)]);
    case 'OPEN_TEXT': {
      const exact = q.key?.exactMatch === true;
      return idOf([...head, q.placeholder ?? '', exact, accepted(q.key?.acceptableAnswers, exact)]);
    }
    case 'ORDERING':
      return idOf([...head, byId(q.items), q.key?.correctOrder ?? []]);
    case 'MATCHING':
      return idOf([...head, byId(q.leftItems), byId(q.rightItems), pairs(q.key?.correctMatches)]);
    case 'TEXTURE_CLICK':
      return idOf([...head, q.modelId, q.textureId, q.key?.areaId ?? null]);
  }
}
