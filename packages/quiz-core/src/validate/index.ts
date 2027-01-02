// validateQuiz: every domain rule of a quiz body valid in v1 (QZ-001…033 where they apply, rewritten by ADR 0006
// R40-R43) and the R42 limits, as findings with a JSON Pointer and params (QZ-011: `params.question` from 1). The
// editor's Kontrola panel and the server (422 VALIDATION_FAILED) run the same function. It takes `unknown` and never
// throws: a list longer than its limit is reported once and its elements are not visited, so findings stay bounded
// (MAX_FINDINGS) and the work is linear in the body.
import { isValidId, MAX_FINDINGS, QUIZ_LIMITS as L } from '../limits/index.js';
import { foldAnswer, normalizeQuiz, withoutDiacritics, type NormalizeOptions } from '../normalize/index.js';
import { codePointsOver, isInstant, isInt, isRecord, isString } from '../shared/text.js';
import { isQuestionType, type Finding, type QuestionType, type Quiz, type QuizInput } from '../types/index.js';

type Rec = Record<string, unknown>;
/** `unfinished`: only something not filled in yet, which a draft may be stored with (QZ-070). */
type Push = (pointer: string, code: string, params?: Record<string, string | number>, unfinished?: boolean) => void;

export interface ValidateOptions {
  /** Leaves out what is only unfinished (QZ-070); the shape, the limits and wrong references are judged all the same. */
  readonly draft?: boolean;
}

/** A required plain text 1..max (after trim): EMPTY or TOO_LONG. `always`: a draft needs it too. */
function text(push: Push, v: unknown, pointer: string, prefix: string, max: number, always = false): void {
  if (!isString(v) || v.trim() === '') push(pointer, `${prefix}_EMPTY`, undefined, !always && isString(v));
  else if (codePointsOver(v, max)) push(pointer, `${prefix}_TOO_LONG`, { max });
}

/**
 * Items of one list: count 2..20 (QZ-012, R42), texts, ids. Returns the ids, or null when the list is unusable (for a
 * draft a list that is only too short is usable: what it holds is judged).
 */
function items(push: Push, v: unknown, pointer: string, draft: boolean): string[] | null {
  if (!Array.isArray(v) || v.length < L.itemsMin) {
    push(pointer, 'QUESTION_TOO_FEW_OPTIONS', { min: L.itemsMin }, Array.isArray(v));
    if (!draft || !Array.isArray(v)) return null;
  }
  if (v.length > L.itemsMax) {
    push(pointer, 'QUESTION_TOO_MANY_OPTIONS', { max: L.itemsMax });
    return null;
  }
  const ids: string[] = [];
  v.forEach((item: unknown, j) => {
    const p = `${pointer}/${j}`;
    if (!isRecord(item)) return push(p, 'ITEM_INVALID');
    const id = item['itemId'];
    // normalizeQuiz mints ids; a missing or repeated one means the body skipped normalization.
    if (!isValidId(id) || ids.includes(id)) push(`${p}/itemId`, 'ITEM_ID_INVALID');
    else ids.push(id);
    text(push, item['text'], `${p}/text`, 'OPTION_TEXT', L.itemTextMax);
  });
  return ids;
}

/** Each element is a known id, none twice. Returns false (after one finding) otherwise. */
function idList(push: Push, v: unknown, pointer: string, known: readonly string[]): v is string[] {
  if (!Array.isArray(v)) return (push(pointer, 'KEY_INVALID'), false);
  const seen = new Set<string>();
  for (const x of v) {
    if (!isString(x) || !known.includes(x)) return (push(pointer, 'KEY_ITEM_UNKNOWN'), false);
    if (seen.has(x)) return (push(pointer, 'KEY_ITEM_DUPLICATE'), false);
    seen.add(x);
  }
  return true;
}

type Check = (push: Push, q: Rec, key: Rec, base: string, draft: boolean) => void;

/** The checks of a question of each type: its own fields and its key. A type without its checks does not compile. */
const CHECKS: Readonly<Record<QuestionType, Check>> = {
  SINGLE_CHOICE: (push, q, k, base, draft) => {
    const ids = items(push, q['options'], `${base}/options`, draft);
    const v = k['correctItemId'];
    const none = v == null || v === '';
    // QZ-013
    if (ids && !(isString(v) && ids.includes(v)))
      push(`${base}/key/correctItemId`, none ? 'KEY_ITEM_MISSING' : 'KEY_ITEM_UNKNOWN', undefined, none);
  },
  MULTIPLE_CHOICE: (push, q, k, base, draft) => {
    const ids = items(push, q['options'], `${base}/options`, draft);
    const v = k['correctItemIds'];
    const p = `${base}/key/correctItemIds`;
    // QZ-014
    if (ids && idList(push, v, p, ids) && v.length === 0) push(p, 'KEY_ITEMS_EMPTY', undefined, true);
  },
  ORDERING: (push, q, k, base, draft) => {
    const ids = items(push, q['items'], `${base}/items`, draft);
    const v = k['correctOrder'];
    const p = `${base}/key/correctOrder`;
    // QZ-016 (R41: the key is the itemIds in the correct order, a full permutation)
    if (ids && idList(push, v, p, ids) && v.length !== ids.length) push(p, 'ORDER_INCOMPLETE');
  },
  MATCHING: (push, q, k, base, draft) => {
    const left = items(push, q['leftItems'], `${base}/leftItems`, draft);
    const right = items(push, q['rightItems'], `${base}/rightItems`, draft);
    if (left && right) matches(push, k['correctMatches'], `${base}/key/correctMatches`, left, right);
  },
  OPEN_TEXT: (push, _q, k, base) => {
    const a = k['acceptableAnswers'];
    const ap = `${base}/key/acceptableAnswers`;
    // QZ-022 (after the tidy of normalizeQuiz at least one remains), R42
    if (!Array.isArray(a) || a.length === 0) push(ap, 'OPEN_ANSWERS_EMPTY', undefined, Array.isArray(a));
    else if (a.length > L.acceptableAnswersMax) push(ap, 'OPEN_ANSWERS_TOO_MANY', { max: L.acceptableAnswersMax });
    else a.forEach((s: unknown, j) => text(push, s, `${ap}/${j}`, 'OPEN_ANSWER', L.acceptableAnswerMax));
    // R40: required boolean, no implicit meaning
    if (typeof k['exactMatch'] !== 'boolean') push(`${base}/key/exactMatch`, 'OPEN_EXACT_MATCH_MISSING');
  },
  TEXTURE_CLICK: (push, q, k, base) => {
    // QZ-024 (R43): model, texture and area are required; whether they exist is checkQuizRefs
    for (const f of ['modelId', 'textureId'] as const)
      if (!isString(q[f]) || q[f] === '' || codePointsOver(q[f], 64))
        push(`${base}/${f}`, 'TEXTURE_REF_MISSING', undefined, q[f] === '');
    // QZ-048: the key names the area by its stable id; whether the texture has it is checkQuizRefs
    const a = k['areaId'];
    if (!isString(a) || a === '') push(`${base}/key/areaId`, 'TEXTURE_AREA_MISSING', undefined, a === '');
    else if (!isValidId(a)) push(`${base}/key/areaId`, 'AREA_ID_INVALID');
  },
};

/** The pairs of a matching question whose two lists are usable. */
function matches(push: Push, m: unknown, mp: string, left: readonly string[], right: readonly string[]): void {
  if (!isRecord(m)) return push(mp, 'KEY_INVALID');
  const entries = Object.entries(m);
  // QZ-020
  // A draft may have no pair only while it has no left item: the editor shows left items in pairs (QZ-070).
  if (entries.length === 0) return push(mp, 'MATCHING_EMPTY', undefined, left.length === 0);
  const usedRight = new Set<string>();
  for (const [l, r] of entries) {
    if (!left.includes(l) || !isString(r) || !right.includes(r)) return push(mp, 'KEY_ITEM_UNKNOWN');
    // QZ-019
    if (usedRight.has(r)) return push(mp, 'MATCHING_RIGHT_TWICE');
    usedRight.add(r);
  }
  // QZ-018: every left item exactly once (keys are unique, all known; so count decides)
  if (entries.length !== left.length) push(mp, 'MATCHING_LEFT_NOT_ONCE');
}

function question(q: unknown, i: number, push0: Push, draft: boolean): void {
  const base = `/questions/${i}`;
  const push: Push = (pointer, code, params, unfinished) =>
    push0(pointer, code, { question: i + 1, ...params }, unfinished);
  if (!isRecord(q)) return push(base, 'QUESTION_INVALID');
  const type = q['type'];
  // QZ-010
  if (!isQuestionType(type)) return push(`${base}/type`, 'QUESTION_TYPE_UNKNOWN');
  // R41: valid and not reserved (no Object.prototype names, main 30. 11.)
  if (!isValidId(q['questionId'])) push(`${base}/questionId`, 'QUESTION_ID_INVALID');
  // QZ-008, R42
  text(push, q['questionText'], `${base}/questionText`, 'QUESTION_TEXT', L.questionTextMax);
  // QZ-007, R42
  if (!isInt(q['points'], L.pointsMin, L.pointsMax))
    push(`${base}/points`, 'QUESTION_POINTS_INVALID', { min: L.pointsMin, max: L.pointsMax });
  const key = q['key'];
  // QZ-006 (R41: the key is the question's own property, no pairing by position)
  if (!isRecord(key)) return push(`${base}/key`, 'QUESTION_KEY_MISSING');
  CHECKS[type](push, q, key, base, draft);
}

/**
 * Whether the hint of an open question, which the student reads, holds one of its accepted answers as a whole word
 * (letter case and kinds of spaces aside, diacritics only where grading counts them, ASM-094). For a warning of the
 * editor: it blocks nothing.
 */
export function hintHasAnswer(hint: string, answers: readonly string[], requireDiacritics = false): boolean {
  const plain = (s: string): string => {
    const folded = foldAnswer(s, false).replace(/ +/g, ' ');
    return requireDiacritics ? folded : withoutDiacritics(folded);
  };
  const text = plain(hint);
  return answers.map(plain).some((answer) => {
    if (answer === '') return false;
    const literal = answer.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
    return new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${literal}(?![\\p{L}\\p{M}\\p{N}])`, 'u').test(text);
  });
}

/** All findings of a normalized quiz body (empty = valid; with `draft`, empty = may be stored as a draft). */
export function validateQuiz(quiz: unknown, { draft = false }: ValidateOptions = {}): Finding[] {
  const out: Finding[] = [];
  const push: Push = (pointer, code, params, unfinished) => {
    if (draft && unfinished) return;
    if (out.length < MAX_FINDINGS) out.push(params === undefined ? { pointer, code } : { pointer, code, params });
  };
  if (!isRecord(quiz)) return (push('', 'QUIZ_INVALID'), out);
  // QZ-001, R42: the name names the quiz in the lists, so a draft needs it too (QZ-070).
  text(push, quiz['name'], '/name', 'QUIZ_NAME', L.nameMax, true);
  // QZ-003 (R42: description required on the server too)
  text(push, quiz['description'], '/description', 'QUIZ_DESCRIPTION', L.descriptionMax);
  // QZ-002 (R42: required, 0 = no limit)
  if (!isInt(quiz['timeLimit'], 0, L.timeLimitMax))
    push('/timeLimit', 'QUIZ_TIME_LIMIT_INVALID', { min: 0, max: L.timeLimitMax });
  const ma = quiz['maxAttempts'];
  if (ma !== null && !isInt(ma, L.maxAttemptsMin, L.maxAttemptsMax))
    push('/maxAttempts', 'QUIZ_MAX_ATTEMPTS_INVALID', { min: L.maxAttemptsMin, max: L.maxAttemptsMax });
  if (typeof quiz['showCorrectAnswers'] !== 'boolean') push('/showCorrectAnswers', 'QUIZ_SETTING_INVALID');
  const pass = quiz['passPercent'];
  if (pass !== undefined && !isInt(pass, L.passPercentMin, L.passPercentMax))
    push('/passPercent', 'QUIZ_PASS_PERCENT_INVALID', { min: L.passPercentMin, max: L.passPercentMax });
  const due = quiz['dueAt'];
  if (due !== undefined && due !== null && !isInstant(due)) push('/dueAt', 'QUIZ_DUE_INVALID');
  const ch = quiz['chapterId'];
  if (ch !== null && (!isString(ch) || ch === '' || codePointsOver(ch, 64))) push('/chapterId', 'QUIZ_CHAPTER_INVALID');
  const qs = quiz['questions'];
  // QZ-005, R42
  if (!Array.isArray(qs) || qs.length < L.questionsMin)
    push('/questions', 'QUIZ_NO_QUESTIONS', undefined, Array.isArray(qs));
  else if (qs.length > L.questionsMax) push('/questions', 'QUIZ_TOO_MANY_QUESTIONS', { max: L.questionsMax });
  else {
    const ids = new Set<string>();
    qs.forEach((q: unknown, i) => {
      question(q, i, push, draft);
      const id = isRecord(q) ? q['questionId'] : undefined;
      if (isString(id)) {
        if (ids.has(id)) push(`/questions/${i}/questionId`, 'QUESTION_ID_INVALID', { question: i + 1 });
        ids.add(id);
      }
    });
  }
  return out;
}

/** True when the value is a valid quiz (the narrowing is backed by validateQuiz). */
export const isValidQuiz = (quiz: unknown): quiz is Quiz => validateQuiz(quiz).length === 0;

export type ParseResult =
  { readonly ok: true; readonly quiz: Quiz } | { readonly ok: false; readonly findings: Finding[] };

/** normalizeQuiz + validateQuiz: what the server does on every save (M3-4); `draft` for a quiz not published. */
export function parseQuiz(input: QuizInput, opts: NormalizeOptions & ValidateOptions): ParseResult {
  const n = normalizeQuiz(input, opts);
  const findings = validateQuiz(n, opts);
  return findings.length === 0 ? { ok: true, quiz: n as Quiz } : { ok: false, findings };
}

/** QZ-032: sum of the points of the questions; questions without valid points count 0. */
export function maxScore(quiz: { readonly questions: readonly unknown[] }): number {
  let sum = 0;
  for (const q of quiz.questions) {
    const p = isRecord(q) ? q['points'] : undefined;
    if (typeof p === 'number' && Number.isFinite(p) && p > 0) sum += p;
  }
  return sum;
}
