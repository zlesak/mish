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

/** The key of an open question as grading reads it; required diacritics (ASM-094) count like the other settings. */
const openKey = (list: readonly string[] | undefined, exact: boolean, diacritics: boolean | undefined) => [
  exact,
  accepted(list, exact),
  ...(diacritics === true ? ['diacritics'] : []),
];

/** What a wording is made of, in the order a difference is said. */
const PARTS = ['TYPE', 'QUESTION_TEXT', 'HINT', 'OPTIONS', 'MODEL', 'CORRECT_ANSWER'] as const;
export type WordingPart = (typeof PARTS)[number];

export interface Wording {
  readonly id: string;
  readonly parts: Readonly<Record<WordingPart, string>>;
}

function wording(
  q: { readonly type: string; readonly questionText: string },
  of: { hint?: string | undefined; options?: unknown; model?: unknown; answer: unknown },
): Wording {
  const parts = {
    TYPE: q.type,
    QUESTION_TEXT: q.questionText,
    HINT: of.hint ?? '',
    OPTIONS: JSON.stringify(of.options ?? null),
    MODEL: JSON.stringify(of.model ?? null),
    CORRECT_ANSWER: JSON.stringify(of.answer ?? null),
  };
  const id = createHash('sha256')
    .update(JSON.stringify(PARTS.map((p) => parts[p])))
    .digest('base64url')
    .slice(0, 16);
  return { id, parts };
}

/** What differs between two wordings of a question; of another type nothing but the text is comparable. */
export function differences(was: Wording, is: Wording): WordingPart[] {
  const compared: readonly WordingPart[] = was.parts.TYPE === is.parts.TYPE ? PARTS : ['TYPE', 'QUESTION_TEXT'];
  return compared.filter((p) => was.parts[p] !== is.parts[p]);
}

/** Of a stored result item: the question as the student saw it and the key it was graded by. */
export function wordingOfResult(item: {
  readonly question: StudentQuestion;
  readonly correctAnswer: CorrectAnswer;
  readonly textureAreas?: GradedItem['textureAreas'];
}): Wording {
  const q = item.question;
  const key = item.correctAnswer;
  switch (q.type) {
    case 'SINGLE_CHOICE':
      return wording(q, { options: inOrder(q.options), answer: key.type === 'SINGLE_CHOICE' ? key.itemId : null });
    case 'MULTIPLE_CHOICE':
      return wording(q, {
        options: inOrder(q.options),
        answer: sorted(key.type === 'MULTIPLE_CHOICE' ? key.itemIds : []),
      });
    case 'OPEN_TEXT': {
      const k = key.type === 'OPEN_TEXT' ? key : undefined;
      const exact = k?.exactMatch === true;
      return wording(q, { hint: q.placeholder, answer: openKey(k?.acceptableAnswers, exact, q.requireDiacritics) });
    }
    case 'ORDERING':
      return wording(q, { options: byId(q.items), answer: key.type === 'ORDERING' ? key.order : [] });
    case 'MATCHING':
      return wording(q, {
        options: [byId(q.leftItems), byId(q.rightItems)],
        answer: pairs(key.type === 'MATCHING' ? key.matches : {}),
      });
    // The attempt letters the areas anew each time: the key is the area's stable id.
    case 'TEXTURE_CLICK':
      return wording(q, {
        model: [q.model?.modelId, q.model?.textureId],
        answer: item.textureAreas?.correct?.areaId ?? null,
      });
  }
}

/** The same of the quiz's question now; a draft may hold an unfinished one, which matches nothing a student saw. */
export function wordingOfQuestion(q: Question): Wording {
  switch (q.type) {
    case 'SINGLE_CHOICE':
      return wording(q, { options: inOrder(q.options), answer: q.key?.correctItemId });
    case 'MULTIPLE_CHOICE':
      return wording(q, { options: inOrder(q.options), answer: sorted(q.key?.correctItemIds) });
    case 'OPEN_TEXT': {
      const exact = q.key?.exactMatch === true;
      return wording(q, { hint: q.placeholder, answer: openKey(q.key?.acceptableAnswers, exact, q.requireDiacritics) });
    }
    case 'ORDERING':
      return wording(q, { options: byId(q.items), answer: q.key?.correctOrder ?? [] });
    case 'MATCHING':
      return wording(q, { options: [byId(q.leftItems), byId(q.rightItems)], answer: pairs(q.key?.correctMatches) });
    case 'TEXTURE_CLICK':
      return wording(q, { model: [q.modelId, q.textureId], answer: q.key?.areaId ?? null });
  }
}
