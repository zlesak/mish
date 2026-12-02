// grade (ASM-029…041 as rewritten by R40, R41, R45, R50): server only. Every question all-or-nothing; the result
// lists every question of the attempt in its order with `outcome` correct / incorrect / unanswered (R45; an empty
// answer is unanswered, ASM-052 as rewritten by #250). Pure,
// deterministic, and it never throws: answers are checked by the same function that guards saving (an invalid
// answer is incorrect), the work is linear in the answers.
import { isEmptyAnswer } from '../answer/empty.js';
import { checkQuestionAnswer } from '../attempt/answer.js';
import { lettersOf } from '../attempt/plan.js';
import { toStudentQuestion } from '../attempt/student.js';
import type { AttemptPlan, AttemptSnapshot, SnapshotQuestion, StudentQuestion } from '../attempt/types.js';
import { foldAnswer } from '../normalize/index.js';
import { isRecord, isString } from '../shared/text.js';
import type { Answer, CorrectAnswer } from '../types/index.js';

export type Outcome = 'correct' | 'incorrect' | 'unanswered';

export interface GradedItem {
  readonly questionId: string;
  readonly outcome: Outcome;
  readonly points: number;
  readonly maxPoints: number;
  /** The question as the student saw it (snapshot for the result, ASM-042/043). */
  readonly question: StudentQuestion;
  /** The student's answer (a checked copy); null when unanswered or invalid. */
  readonly answer: Answer | null;
  /** The key in the student's terms; serialized only through resultView with revealKey (R47). */
  readonly correctAnswer: CorrectAnswer;
}

export interface GradeResult {
  readonly items: readonly GradedItem[];
  readonly totalScore: number;
  readonly maxScore: number;
  /** totalScore / maxScore × 100, not rounded; 0 when maxScore is 0 (ASM-040). */
  readonly percentage: number;
}

/** One submitted answer; extra ones for the same question are ignored (ASM-041), unknown questions too (ASM-039). */
export interface SubmittedAnswer {
  readonly questionId: string;
  readonly answer: unknown;
}

export function correctAnswerOf(q: SnapshotQuestion, plan: AttemptPlan): CorrectAnswer {
  switch (q.type) {
    case 'SINGLE_CHOICE':
      return { type: q.type, itemId: q.key.correctItemId };
    case 'MULTIPLE_CHOICE':
      return { type: q.type, itemIds: [...q.key.correctItemIds] };
    case 'OPEN_TEXT':
      return { type: q.type, acceptableAnswers: [...q.key.acceptableAnswers], exactMatch: q.key.exactMatch };
    case 'ORDERING':
      return { type: q.type, order: [...q.key.correctOrder] };
    case 'MATCHING':
      return { type: q.type, matches: Object.fromEntries(Object.entries(q.key.correctMatches)) };
    case 'TEXTURE_CLICK':
      return { type: q.type, letter: lettersOf(q, plan).find((l) => l.color === q.key.areaColor)?.letter ?? '' };
  }
}

/** Is a checked answer correct? */
export function isCorrect(q: SnapshotQuestion, plan: AttemptPlan, a: Answer): boolean {
  switch (q.type) {
    // ASM-031
    case 'SINGLE_CHOICE':
      return a.type === q.type && a.itemId === q.key.correctItemId;
    // ASM-030: equal sets (both are duplicate-free, so equal size + inclusion)
    case 'MULTIPLE_CHOICE': {
      if (a.type !== q.type) return false;
      const key = new Set(q.key.correctItemIds);
      return a.itemIds.length === key.size && a.itemIds.every((id) => key.has(id));
    }
    // ASM-033 (R41): the student's sequence of itemIds equals the key element by element
    case 'ORDERING': {
      if (a.type !== q.type) return false;
      const key = q.key.correctOrder;
      return a.order.length === key.length && a.order.every((id, i) => id === key[i]);
    }
    // ASM-032 (R41): the whole map equals the key; a missing pair is wrong
    case 'MATCHING': {
      if (a.type !== q.type) return false;
      const key = Object.entries(q.key.correctMatches);
      return (
        Object.keys(a.matches).length === key.length &&
        key.every(([l, r]) => Object.hasOwn(a.matches, l) && a.matches[l] === r)
      );
    }
    // ASM-034/035 (R40): trimmed; case decides only with exactMatch; diacritics always decide
    case 'OPEN_TEXT': {
      if (a.type !== q.type) return false;
      const exact = q.key.exactMatch === true;
      const given = foldAnswer(a.text, exact);
      return q.key.acceptableAnswers.some((s) => foldAnswer(s, exact) === given);
    }
    // ASM-036 (R50): the letter of this attempt, translated to its colour, equals the key's area colour
    case 'TEXTURE_CLICK': {
      if (a.type !== q.type) return false;
      const color = lettersOf(q, plan).find((l) => l.letter === a.letter)?.color;
      return color !== undefined && color === q.key.areaColor;
    }
  }
}

export function grade(snapshot: AttemptSnapshot, plan: AttemptPlan, answers: readonly SubmittedAnswer[]): GradeResult {
  const first = new Map<string, unknown>();
  if (Array.isArray(answers))
    for (const s of answers as unknown[])
      if (isRecord(s) && isString(s['questionId']) && !first.has(s['questionId']))
        first.set(s['questionId'], s['answer']);

  let totalScore = 0;
  let max = 0;
  const items = snapshot.questions.map((q, index): GradedItem => {
    max += q.points;
    const base = {
      questionId: q.questionId,
      maxPoints: q.points,
      question: toStudentQuestion(q, plan, index + 1),
      correctAnswer: correctAnswerOf(q, plan),
    };
    // R45, ASM-038: unanswered is reachable and worth 0
    if (!first.has(q.questionId)) return { ...base, outcome: 'unanswered', points: 0, answer: null };
    const checked = checkQuestionAnswer(q, plan, first.get(q.questionId));
    // ASM-037: an answer of another type (or otherwise invalid) is incorrect
    if (!checked.ok) return { ...base, outcome: 'incorrect', points: 0, answer: null };
    // ASM-052 (#250): a cleared answer (stored explicitly empty to keep its clientSeq) is not an answer
    if (isEmptyAnswer(checked.answer)) return { ...base, outcome: 'unanswered', points: 0, answer: null };
    // ASM-029: all or nothing
    const ok = isCorrect(q, plan, checked.answer);
    if (ok) totalScore += q.points;
    return { ...base, outcome: ok ? 'correct' : 'incorrect', points: ok ? q.points : 0, answer: checked.answer };
  });
  // ASM-040
  return { items, totalScore, maxScore: max, percentage: max === 0 ? 0 : (totalScore / max) * 100 };
}
