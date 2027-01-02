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
import { matchOpenAnswer } from '../normalize/index.js';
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
  /**
   * Texture questions only, SERVER ONLY (resultView never copies it, R50): the area of the chosen letter and the key's
   * area, by stable id and with the name of the attempt's own model version (ASM-068, MOD-033, AN-065). Lets the
   * question analysis and the learning statements count by area id without the attempt's lettering.
   */
  readonly textureAreas?: { readonly chosen: GradedArea | null; readonly correct: GradedArea | null };
}

/** An area as the result keeps it (server only). */
export interface GradedArea {
  readonly areaId: string;
  readonly name: string;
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
      return { type: q.type, letter: lettersOf(q, plan).find((l) => l.areaId === q.key.areaId)?.letter ?? '' };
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
    // ASM-034/035 (R40): trimmed; case decides only with exactMatch. ASM-094: diacritics only with requireDiacritics
    case 'OPEN_TEXT': {
      if (a.type !== q.type) return false;
      const { kind } = matchOpenAnswer(a.text, q.key.acceptableAnswers, q.key.exactMatch === true);
      return kind === 'same' || (kind === 'diacritics' && q.requireDiacritics !== true);
    }
    // ASM-068 (R50, R88): the letter of this attempt, translated to its area's stable id, equals the key's `areaId`
    case 'TEXTURE_CLICK': {
      if (a.type !== q.type) return false;
      const areaId = lettersOf(q, plan).find((l) => l.letter === a.letter)?.areaId;
      return areaId !== undefined && areaId === q.key.areaId;
    }
  }
}

/** The chosen and the key's area of a texture question from the snapshot (server only, see GradedItem). */
function textureAreasOf(
  q: Extract<SnapshotQuestion, { type: 'TEXTURE_CLICK' }>,
  plan: AttemptPlan,
  chosen: Answer | null,
): { chosen: GradedArea | null; correct: GradedArea | null } {
  const area = (areaId: string | undefined): GradedArea | null => {
    const a = areaId === undefined ? undefined : q.areas.find((x) => x.areaId === areaId);
    return a === undefined ? null : { areaId: a.areaId, name: a.name };
  };
  const letter = chosen?.type === 'TEXTURE_CLICK' ? chosen.letter : undefined;
  return {
    chosen: letter === undefined ? null : area(lettersOf(q, plan).find((l) => l.letter === letter)?.areaId),
    correct: area(q.key.areaId),
  };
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
    const areas = (chosen: Answer | null) =>
      q.type === 'TEXTURE_CLICK' ? { textureAreas: textureAreasOf(q, plan, chosen) } : {};
    // R45, ASM-038: unanswered is reachable and worth 0
    if (!first.has(q.questionId)) return { ...base, ...areas(null), outcome: 'unanswered', points: 0, answer: null };
    const checked = checkQuestionAnswer(q, plan, first.get(q.questionId));
    // ASM-037: an answer of another type (or otherwise invalid) is incorrect
    if (!checked.ok) return { ...base, ...areas(null), outcome: 'incorrect', points: 0, answer: null };
    // ASM-052 (#250): a cleared answer (stored explicitly empty to keep its clientSeq) is not an answer
    if (isEmptyAnswer(checked.answer))
      return { ...base, ...areas(null), outcome: 'unanswered', points: 0, answer: null };
    // ASM-029: all or nothing
    const ok = isCorrect(q, plan, checked.answer);
    if (ok) totalScore += q.points;
    return {
      ...base,
      ...areas(checked.answer),
      outcome: ok ? 'correct' : 'incorrect',
      points: ok ? q.points : 0,
      answer: checked.answer,
    };
  });
  // ASM-040
  return { items, totalScore, maxScore: max, percentage: max === 0 ? 0 : (totalScore / max) * 100 };
}
