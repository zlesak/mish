// A student's answer against the attempt (S7, R42, R48): the type of the question, only its own item ids and
// letters, nothing twice, the open answer at most 1000 code points. The module rejects anything else when saving
// (422 ANSWER_INVALID with the pointer); grading uses the same check, so an invalid answer is simply incorrect.
// Returns a fresh copy with known fields only (nothing the client sent beyond the answer is ever stored).
import { QUIZ_LIMITS } from '../limits/index.js';
import { codePointsOver, isRecord, isString } from '../shared/text.js';
import type { Answer, Finding } from '../types/index.js';
import { lettersOf, orderedItems } from './plan.js';
import type { AttemptPlan, AttemptSnapshot, SnapshotQuestion } from './types.js';

export type AnswerCheck =
  { readonly ok: true; readonly answer: Answer } | { readonly ok: false; readonly finding: Finding };

const bad = (pointer: string): AnswerCheck => ({ ok: false, finding: { pointer, code: 'ANSWER_INVALID' } });

/** Distinct known ids, at most `known.size` of them; null otherwise. */
function ids(v: unknown, known: ReadonlySet<string>): string[] | null {
  if (!Array.isArray(v) || v.length > known.size) return null;
  const seen = new Set<string>();
  for (const x of v) {
    if (!isString(x) || !known.has(x) || seen.has(x)) return null;
    seen.add(x);
  }
  return [...seen];
}

export function checkQuestionAnswer(q: SnapshotQuestion, plan: AttemptPlan, answer: unknown): AnswerCheck {
  if (!isRecord(answer) || answer['type'] !== q.type) return bad('/type');
  switch (q.type) {
    case 'SINGLE_CHOICE': {
      const v = answer['itemId'];
      return isString(v) && q.options.some((o) => o.itemId === v)
        ? { ok: true, answer: { type: q.type, itemId: v } }
        : bad('/itemId');
    }
    case 'MULTIPLE_CHOICE': {
      const v = ids(answer['itemIds'], new Set(q.options.map((o) => o.itemId)));
      return v ? { ok: true, answer: { type: q.type, itemIds: v } } : bad('/itemIds');
    }
    case 'ORDERING': {
      // A partial order is a valid (incorrect) answer: the student may not have placed every item yet.
      const v = ids(answer['order'], new Set(orderedItems(q, plan).map((i) => i.itemId)));
      return v ? { ok: true, answer: { type: q.type, order: v } } : bad('/order');
    }
    case 'MATCHING': {
      const m = answer['matches'];
      if (!isRecord(m)) return bad('/matches');
      const left = new Set(q.leftItems.map((i) => i.itemId));
      const right = new Set(q.rightItems.map((i) => i.itemId));
      const entries = Object.entries(m);
      if (entries.length > left.size) return bad('/matches');
      for (const [l, r] of entries) if (!left.has(l) || !isString(r) || !right.has(r)) return bad('/matches');
      return { ok: true, answer: { type: q.type, matches: Object.fromEntries(entries) as Record<string, string> } };
    }
    case 'OPEN_TEXT': {
      const v = answer['text'];
      return isString(v) && !codePointsOver(v, QUIZ_LIMITS.answerTextMax)
        ? { ok: true, answer: { type: q.type, text: v } }
        : bad('/text');
    }
    case 'TEXTURE_CLICK': {
      const v = answer['letter'];
      return isString(v) && lettersOf(q, plan).some((l) => l.letter === v)
        ? { ok: true, answer: { type: q.type, letter: v } }
        : bad('/letter');
    }
  }
}

/** checkQuestionAnswer for `questionId` of the attempt; an unknown question is QUESTION_UNKNOWN (S7: never ignored). */
export function checkAnswer(
  snapshot: AttemptSnapshot,
  plan: AttemptPlan,
  questionId: string,
  answer: unknown,
): AnswerCheck {
  const q = snapshot.questions.find((x) => x.questionId === questionId);
  if (!q) return { ok: false, finding: { pointer: '/questionId', code: 'QUESTION_UNKNOWN' } };
  return checkQuestionAnswer(q, plan, answer);
}
