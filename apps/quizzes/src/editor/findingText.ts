import type { TFunction } from '@mish/i18n';
import type { QuestionType } from '@mish/quiz-core';
import { questionOf, type EditorFinding } from './check';

// check:i18n reads literal keys only (a computed key cannot be checked for missing or unused texts), so every text the
// editor picks by a code or a kind is written out here, once.

/** The sentence for a finding of quiz-core or of the server, from the `quiz-editor` catalogue; params as the finding has them. */
export function findingText(t: TFunction<'quiz-editor'>, finding: Pick<EditorFinding, 'code' | 'params'>): string {
  const p = finding.params ?? {};
  switch (finding.code) {
    case 'QUIZ_INVALID':
      return t('quiz-editor:findings.QUIZ_INVALID', p);
    case 'QUIZ_NAME_EMPTY':
      return t('quiz-editor:findings.QUIZ_NAME_EMPTY', p);
    case 'QUIZ_NAME_TOO_LONG':
      return t('quiz-editor:findings.QUIZ_NAME_TOO_LONG', p);
    case 'QUIZ_DESCRIPTION_EMPTY':
      return t('quiz-editor:findings.QUIZ_DESCRIPTION_EMPTY', p);
    case 'QUIZ_DESCRIPTION_TOO_LONG':
      return t('quiz-editor:findings.QUIZ_DESCRIPTION_TOO_LONG', p);
    case 'QUIZ_TIME_LIMIT_INVALID':
      return t('quiz-editor:findings.QUIZ_TIME_LIMIT_INVALID', p);
    case 'QUIZ_MAX_ATTEMPTS_INVALID':
      return t('quiz-editor:findings.QUIZ_MAX_ATTEMPTS_INVALID', p);
    case 'QUIZ_PASS_PERCENT_INVALID':
      return t('quiz-editor:findings.QUIZ_PASS_PERCENT_INVALID', p);
    case 'QUIZ_DUE_INVALID':
      return t('quiz-editor:findings.QUIZ_DUE_INVALID', p);
    case 'QUIZ_SETTING_INVALID':
      return t('quiz-editor:findings.QUIZ_SETTING_INVALID', p);
    case 'QUIZ_CHAPTER_INVALID':
      return t('quiz-editor:findings.QUIZ_CHAPTER_INVALID', p);
    case 'CHAPTER_NOT_FOUND':
      return t('quiz-editor:findings.CHAPTER_NOT_FOUND', p);
    case 'CHAPTER_NOT_SHARED':
      return t('quiz-editor:findings.CHAPTER_NOT_SHARED', p);
    case 'QUIZ_NO_QUESTIONS':
      return t('quiz-editor:findings.QUIZ_NO_QUESTIONS', p);
    case 'QUIZ_TOO_MANY_QUESTIONS':
      return t('quiz-editor:findings.QUIZ_TOO_MANY_QUESTIONS', p);
    case 'QUESTION_INVALID':
      return t('quiz-editor:findings.QUESTION_INVALID', p);
    case 'QUESTION_TYPE_UNKNOWN':
      return t('quiz-editor:findings.QUESTION_TYPE_UNKNOWN', p);
    case 'QUESTION_ID_INVALID':
      return t('quiz-editor:findings.QUESTION_ID_INVALID', p);
    case 'QUESTION_TEXT_EMPTY':
      return t('quiz-editor:findings.QUESTION_TEXT_EMPTY', p);
    case 'QUESTION_TEXT_TOO_LONG':
      return t('quiz-editor:findings.QUESTION_TEXT_TOO_LONG', p);
    case 'QUESTION_POINTS_INVALID':
      return t('quiz-editor:findings.QUESTION_POINTS_INVALID', p);
    case 'QUESTION_KEY_MISSING':
      return t('quiz-editor:findings.QUESTION_KEY_MISSING', p);
    case 'QUESTION_TOO_FEW_OPTIONS':
      return t('quiz-editor:findings.QUESTION_TOO_FEW_OPTIONS', p);
    case 'QUESTION_TOO_MANY_OPTIONS':
      return t('quiz-editor:findings.QUESTION_TOO_MANY_OPTIONS', p);
    case 'ITEM_INVALID':
      return t('quiz-editor:findings.ITEM_INVALID', p);
    case 'ITEM_ID_INVALID':
      return t('quiz-editor:findings.ITEM_ID_INVALID', p);
    case 'OPTION_TEXT_EMPTY':
      return t('quiz-editor:findings.OPTION_TEXT_EMPTY', p);
    case 'OPTION_TEXT_TOO_LONG':
      return t('quiz-editor:findings.OPTION_TEXT_TOO_LONG', p);
    case 'KEY_INVALID':
      return t('quiz-editor:findings.KEY_INVALID', p);
    case 'KEY_ITEM_UNKNOWN':
      return t('quiz-editor:findings.KEY_ITEM_UNKNOWN', p);
    case 'KEY_ITEM_DUPLICATE':
      return t('quiz-editor:findings.KEY_ITEM_DUPLICATE', p);
    case 'KEY_ITEM_MISSING':
      return t('quiz-editor:findings.KEY_ITEM_MISSING', p);
    case 'KEY_ITEMS_EMPTY':
      return t('quiz-editor:findings.KEY_ITEMS_EMPTY', p);
    case 'ORDER_INCOMPLETE':
      return t('quiz-editor:findings.ORDER_INCOMPLETE', p);
    case 'MATCHING_EMPTY':
      return t('quiz-editor:findings.MATCHING_EMPTY', p);
    case 'MATCHING_RIGHT_TWICE':
      return t('quiz-editor:findings.MATCHING_RIGHT_TWICE', p);
    case 'MATCHING_LEFT_NOT_ONCE':
      return t('quiz-editor:findings.MATCHING_LEFT_NOT_ONCE', p);
    case 'OPEN_ANSWERS_EMPTY':
      return t('quiz-editor:findings.OPEN_ANSWERS_EMPTY', p);
    case 'OPEN_ANSWERS_TOO_MANY':
      return t('quiz-editor:findings.OPEN_ANSWERS_TOO_MANY', p);
    case 'OPEN_ANSWER_EMPTY':
      return t('quiz-editor:findings.OPEN_ANSWER_EMPTY', p);
    case 'OPEN_ANSWER_TOO_LONG':
      return t('quiz-editor:findings.OPEN_ANSWER_TOO_LONG', p);
    case 'OPEN_EXACT_MATCH_MISSING':
      return t('quiz-editor:findings.OPEN_EXACT_MATCH_MISSING', p);
    case 'TEXTURE_REF_MISSING':
      return t('quiz-editor:findings.TEXTURE_REF_MISSING', p);
    case 'TEXTURE_AREA_MISSING':
      return t('quiz-editor:findings.TEXTURE_AREA_MISSING', p);
    case 'AREA_ID_INVALID':
      return t('quiz-editor:findings.AREA_ID_INVALID', p);
    case 'MODEL_NOT_FOUND':
      return t('quiz-editor:findings.MODEL_NOT_FOUND', p);
    case 'TEXTURE_NOT_FOUND':
      return t('quiz-editor:findings.TEXTURE_NOT_FOUND', p);
    case 'MODEL_NOT_PUBLISHED':
      return t('quiz-editor:findings.MODEL_NOT_PUBLISHED', p);
    case 'AREA_NOT_FOUND':
      return t('quiz-editor:findings.AREA_NOT_FOUND', p);
    default:
      return t('quiz-editor:findings.UNKNOWN', p);
  }
}

/**
 * What a finding is about when it is only not filled in yet, in a word for the line of what is left; undefined for what
 * is broken.
 */
export function todoWord(
  t: TFunction<'quiz-editor'>,
  { code, pointer }: Pick<EditorFinding, 'code' | 'pointer'>,
): string | undefined {
  if (code === 'QUIZ_NAME_EMPTY') return t('quiz-editor:check.todo.name');
  if (code === 'QUIZ_DESCRIPTION_EMPTY') return t('quiz-editor:check.todo.description');
  if (code === 'QUIZ_NO_QUESTIONS') return t('quiz-editor:check.todo.questions');
  const q = questionOf(pointer);
  return q !== null && UNFILLED.has(code) ? t('quiz-editor:check.todo.question', { n: q + 1 }) : undefined;
}

const UNFILLED: ReadonlySet<string> = new Set([
  'QUESTION_TEXT_EMPTY',
  'QUESTION_KEY_MISSING',
  'KEY_ITEM_MISSING',
  'KEY_ITEMS_EMPTY',
  'OPTION_TEXT_EMPTY',
  'MATCHING_EMPTY',
  'OPEN_ANSWERS_EMPTY',
  'OPEN_ANSWER_EMPTY',
  'TEXTURE_REF_MISSING',
  'TEXTURE_AREA_MISSING',
]);

/** Codes this module has a text for (the test compares them with quiz-core's). */
export const FINDING_CODES: readonly string[] = [
  'QUIZ_INVALID',
  'QUIZ_NAME_EMPTY',
  'QUIZ_NAME_TOO_LONG',
  'QUIZ_DESCRIPTION_EMPTY',
  'QUIZ_DESCRIPTION_TOO_LONG',
  'QUIZ_TIME_LIMIT_INVALID',
  'QUIZ_MAX_ATTEMPTS_INVALID',
  'QUIZ_PASS_PERCENT_INVALID',
  'QUIZ_DUE_INVALID',
  'QUIZ_SETTING_INVALID',
  'QUIZ_CHAPTER_INVALID',
  'CHAPTER_NOT_FOUND',
  'CHAPTER_NOT_SHARED',
  'QUIZ_NO_QUESTIONS',
  'QUIZ_TOO_MANY_QUESTIONS',
  'QUESTION_INVALID',
  'QUESTION_TYPE_UNKNOWN',
  'QUESTION_ID_INVALID',
  'QUESTION_TEXT_EMPTY',
  'QUESTION_TEXT_TOO_LONG',
  'QUESTION_POINTS_INVALID',
  'QUESTION_KEY_MISSING',
  'KEY_ITEM_MISSING',
  'QUESTION_TOO_FEW_OPTIONS',
  'QUESTION_TOO_MANY_OPTIONS',
  'ITEM_INVALID',
  'ITEM_ID_INVALID',
  'OPTION_TEXT_EMPTY',
  'OPTION_TEXT_TOO_LONG',
  'KEY_INVALID',
  'KEY_ITEM_UNKNOWN',
  'KEY_ITEM_DUPLICATE',
  'KEY_ITEM_MISSING',
  'KEY_ITEMS_EMPTY',
  'ORDER_INCOMPLETE',
  'MATCHING_EMPTY',
  'MATCHING_RIGHT_TWICE',
  'MATCHING_LEFT_NOT_ONCE',
  'OPEN_ANSWERS_EMPTY',
  'OPEN_ANSWERS_TOO_MANY',
  'OPEN_ANSWER_EMPTY',
  'OPEN_ANSWER_TOO_LONG',
  'OPEN_EXACT_MATCH_MISSING',
  'TEXTURE_REF_MISSING',
  'TEXTURE_AREA_MISSING',
  'AREA_ID_INVALID',
  'MODEL_NOT_FOUND',
  'TEXTURE_NOT_FOUND',
  'MODEL_NOT_PUBLISHED',
  'AREA_NOT_FOUND',
];

/** The name of a question type. */
export function typeLabel(t: TFunction<'quiz-editor'>, type: QuestionType): string {
  switch (type) {
    case 'SINGLE_CHOICE':
      return t('quiz-editor:questions.types.SINGLE_CHOICE');
    case 'MULTIPLE_CHOICE':
      return t('quiz-editor:questions.types.MULTIPLE_CHOICE');
    case 'OPEN_TEXT':
      return t('quiz-editor:questions.types.OPEN_TEXT');
    case 'MATCHING':
      return t('quiz-editor:questions.types.MATCHING');
    case 'ORDERING':
      return t('quiz-editor:questions.types.ORDERING');
    case 'TEXTURE_CLICK':
      return t('quiz-editor:questions.types.TEXTURE_CLICK');
  }
}

export type RowKind = 'option' | 'item' | 'answer' | 'pair';
export type RowAction = 'up' | 'down' | 'remove';

/** Accessible name of a row's button: "Posunout možnost 2 nahoru"; `n` counts from 1. */
export function rowActionLabel(t: TFunction<'quiz-editor'>, action: RowAction, kind: RowKind, n: number): string {
  switch (`${action}.${kind}`) {
    case 'up.option':
      return t('quiz-editor:rows.up.option', { n });
    case 'up.item':
      return t('quiz-editor:rows.up.item', { n });
    case 'up.answer':
      return t('quiz-editor:rows.up.answer', { n });
    case 'up.pair':
      return t('quiz-editor:rows.up.pair', { n });
    case 'down.option':
      return t('quiz-editor:rows.down.option', { n });
    case 'down.item':
      return t('quiz-editor:rows.down.item', { n });
    case 'down.answer':
      return t('quiz-editor:rows.down.answer', { n });
    case 'down.pair':
      return t('quiz-editor:rows.down.pair', { n });
    case 'remove.option':
      return t('quiz-editor:rows.remove.option', { n });
    case 'remove.item':
      return t('quiz-editor:rows.remove.item', { n });
    case 'remove.answer':
      return t('quiz-editor:rows.remove.answer', { n });
    case 'remove.pair':
      return t('quiz-editor:rows.remove.pair', { n });
    default:
      return '';
  }
}

/** The visible text of the "add a row" button. */
export function rowAddLabel(t: TFunction<'quiz-editor'>, kind: RowKind): string {
  switch (kind) {
    case 'option':
      return t('quiz-editor:rows.add.option');
    case 'item':
      return t('quiz-editor:rows.add.item');
    case 'answer':
      return t('quiz-editor:rows.add.answer');
    case 'pair':
      return t('quiz-editor:rows.add.pair');
  }
}
