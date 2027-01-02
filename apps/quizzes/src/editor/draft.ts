// The editor's working copy of a quiz (#90): what the form edits, and the two conversions at its edges – from the
// server's `QuizWithAnswers` (the author's own view, key included) and to the API's `QuizInput`. The rules of a valid
// quiz are not here: `check.ts` asks `@mish/quiz-core` (validateQuiz, checkQuizForPublish), so the editor holds no
// copy of them. This file only keeps the data in a shape a form can edit: numbers as the text typed in the field, a
// matching question as rows of pairs, an ordering question as its items in the author's (correct) order.
import {
  maxScore,
  newQuestion,
  normalizeQuiz,
  PASS_PERCENT_DEFAULT,
  passPercentOf,
  type QuestionInput,
  type QuestionType,
} from '@mish/quiz-core';
import { instantToLocal, localToInstant } from '@mish/i18n';
import type { QuestionWithKey, QuizInput, QuizWithAnswers } from '@mish/api-client/quizzes';

/** An option, an ordering item, a matching side or an accepted answer; `id` is the `itemId` (a temporary one when new). */
export interface DraftItem {
  id: string;
  text: string;
  /** What the row of the form is known by, where a save has since given the item another id (`rowKey`). */
  key?: string;
}

/** One row of a matching question: the left item and the right item that belongs to it (the key, R41). */
export interface DraftPair {
  /** The same as `left.id`. */
  id: string;
  /** As `DraftItem.key`. */
  key?: string;
  left: DraftItem;
  right: DraftItem;
}

interface QuestionBase {
  /** The `questionId`: minted here for a new question (the server keeps a valid one, QZ-025). */
  uid: string;
  text: string;
  /** What is typed in the field; parsed in `toInput`. */
  points: string;
  /** QZ-094: the subchapter of the chapter that explains the question; absent = none. */
  subchapterId?: string;
}

export type DraftQuestion = QuestionBase &
  (
    | { type: 'SINGLE_CHOICE'; options: DraftItem[]; correct: string | null }
    | { type: 'MULTIPLE_CHOICE'; options: DraftItem[]; correct: string[] }
    | { type: 'OPEN_TEXT'; placeholder: string; answers: DraftItem[]; exactMatch: boolean; requireDiacritics?: boolean }
    | {
        type: 'MATCHING';
        pairs: DraftPair[];
        /** Right items of a stored question that match no left item: kept as they are (the form cannot make them). */
        extraRight: DraftItem[];
      }
    | { type: 'ORDERING'; items: DraftItem[] }
    | { type: 'TEXTURE_CLICK'; modelId: string; textureId: string; areaId: string }
  );

export interface Draft {
  name: string;
  description: string;
  chapterId: string | null;
  /** Minutes as typed; 0 = no limit. */
  timeLimit: string;
  /** As typed; empty = unlimited (R44). */
  maxAttempts: string;
  showCorrectAnswers: boolean;
  /** Per cent as typed, 1–100. */
  passPercent: string;
  /** QZ-093: whether the quiz has a date; the day and time are what the fields hold, in the browser's zone. */
  due: boolean;
  dueDay: string;
  dueTime: string;
  closeAfterDue: boolean;
  questions: DraftQuestion[];
}

/** The time a newly ticked date starts with: the end of the chosen day. */
export const DUE_TIME_DEFAULT = '23:59';

const NO_DUE = { due: false, dueDay: '', dueTime: DUE_TIME_DEFAULT, closeAfterDue: false } as const;

function dueFields(quiz: Pick<QuizWithAnswers, 'dueAt' | 'closeAfterDue'>) {
  if (!quiz.dueAt) return NO_DUE;
  const { day, time } = instantToLocal(quiz.dueAt);
  return { due: true, dueDay: day, dueTime: time, closeAfterDue: quiz.closeAfterDue === true };
}

/** The instant the fields say; '' while they do not say one, which the check reports (QUIZ_DUE_INVALID). */
export function dueInstant(day: string, time: string): string {
  try {
    return localToInstant(day, time).toISOString();
  } catch {
    return '';
  }
}

/** A random id; the server replaces every item id it did not store itself (R41), so these never reach other users. */
export const newId = (): string => crypto.randomUUID();

const item = (): DraftItem => ({ id: newId(), text: '' });

/** A new question as the editor adds it: the defaults of quiz-core (R40: open answer with exact match OFF). */
export function createQuestion(type: QuestionType): DraftQuestion {
  return fromCore(newQuestion(type, newId));
}

/** quiz-core's `newQuestion` shape → the form's. */
function fromCore(q: QuestionInput): DraftQuestion {
  const base = { uid: newId(), text: q.questionText, points: String(q.points) };
  switch (q.type) {
    case 'SINGLE_CHOICE':
      return { ...base, type: q.type, options: q.options.map(toItem), correct: null };
    case 'MULTIPLE_CHOICE':
      return { ...base, type: q.type, options: q.options.map(toItem), correct: [] };
    case 'OPEN_TEXT':
      return {
        ...base,
        type: q.type,
        placeholder: '',
        answers: [item()],
        exactMatch: q.key?.exactMatch === true,
        requireDiacritics: false,
      };
    case 'MATCHING':
      return {
        ...base,
        type: q.type,
        pairs: q.leftItems.map((left, i) => pair(toItem(left), toItem(q.rightItems[i]!))),
        extraRight: [],
      };
    case 'ORDERING':
      return { ...base, type: q.type, items: q.items.map(toItem) };
    case 'TEXTURE_CLICK':
      return { ...base, type: q.type, modelId: '', textureId: '', areaId: '' };
  }
}

const toItem = (i: { itemId?: string | null; text: string }): DraftItem => ({ id: i.itemId ?? newId(), text: i.text });
const pair = (left: DraftItem, right: DraftItem): DraftPair => ({ id: left.id, left, right });

/** The form's start: one empty single-choice question, R40 defaults, answers hidden from students (R47). */
export function emptyDraft(): Draft {
  return {
    name: '',
    description: '',
    chapterId: null,
    timeLimit: '0',
    maxAttempts: '',
    showCorrectAnswers: false,
    passPercent: String(PASS_PERCENT_DEFAULT),
    ...NO_DUE,
    questions: [createQuestion('SINGLE_CHOICE')],
  };
}

const fromItem = (i: { itemId: string; text: string }): DraftItem => ({ id: i.itemId, text: i.text });

type Stored<T extends QuestionType> = Extract<QuestionWithKey, { type: T }>;
type Drafted<T extends QuestionType> = Extract<DraftQuestion, { type: T }>;

/** A stored question of each type → the form's. */
const FROM_STORED: { readonly [T in QuestionType]: (q: Stored<T>, base: QuestionBase) => Drafted<T> } = {
  SINGLE_CHOICE: (q, base) => ({
    ...base,
    type: q.type,
    options: q.options.map(fromItem),
    correct: q.key.correctItemId || null,
  }),
  MULTIPLE_CHOICE: (q, base) => ({
    ...base,
    type: q.type,
    options: q.options.map(fromItem),
    correct: [...q.key.correctItemIds],
  }),
  OPEN_TEXT: (q, base) => ({
    ...base,
    type: q.type,
    placeholder: q.placeholder ?? '',
    // A draft stored without an answer gets a row to type into, as a new question has.
    answers: q.key.acceptableAnswers.length ? q.key.acceptableAnswers.map((text) => ({ id: newId(), text })) : [item()],
    exactMatch: q.key.exactMatch,
    requireDiacritics: q.requireDiacritics === true,
  }),
  MATCHING: (q, base) => {
    const right = new Map(q.rightItems.map((r) => [r.itemId, r]));
    const matches = q.key.correctMatches;
    const used = new Set<string>();
    const pairs: DraftPair[] = q.leftItems.flatMap((left) => {
      const match = Object.hasOwn(matches, left.itemId) ? right.get(matches[left.itemId]!) : undefined;
      if (!match) return [];
      used.add(match.itemId);
      return [pair(fromItem(left), fromItem(match))];
    });
    return {
      ...base,
      type: q.type,
      pairs,
      extraRight: q.rightItems.filter((r) => !used.has(r.itemId)).map(fromItem),
    };
  },
  ORDERING: (q, base) => {
    // The editor's view is in the author's order: `items` as stored, the key is that order (R41).
    const byId = new Map(q.items.map((i) => [i.itemId, i]));
    const ordered = q.key.correctOrder.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    const rest = q.items.filter((i) => !q.key.correctOrder.includes(i.itemId));
    return { ...base, type: q.type, items: [...ordered, ...rest].map(fromItem) };
  },
  TEXTURE_CLICK: (q, base) => ({
    ...base,
    type: q.type,
    modelId: q.modelId,
    textureId: q.textureId,
    areaId: q.key.areaId,
  }),
};

function fromStored(q: QuestionWithKey): DraftQuestion {
  const base = {
    uid: q.questionId ?? newId(),
    text: q.questionText,
    points: String(q.points),
    ...(q.subchapterId ? { subchapterId: q.subchapterId } : {}),
  };
  // The row of `q.type` takes exactly this `q`; the compiler cannot follow that through the lookup.
  const convert = FROM_STORED[q.type] as (q: QuestionWithKey, base: QuestionBase) => DraftQuestion;
  return convert(q, base);
}

/** The stored quiz (the server's answer to `getQuizWithAnswers`, `createQuiz` or `updateQuiz`) → the form's data. */
export function fromQuiz(quiz: QuizWithAnswers): Draft {
  return {
    name: quiz.name ?? '',
    description: quiz.description ?? '',
    chapterId: quiz.chapterId ?? null,
    timeLimit: String(quiz.timeLimit),
    maxAttempts: quiz.maxAttempts == null ? '' : String(quiz.maxAttempts),
    showCorrectAnswers: quiz.showCorrectAnswers,
    passPercent: String(passPercentOf(quiz.passPercent)),
    ...dueFields(quiz),
    questions: quiz.questions.map(fromStored),
  };
}

/** Whole non-negative number typed in a field, `NaN` for anything else (validateQuiz then reports it). */
const whole = (text: string): number => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN);

/**
 * The API's body. A field that is not valid yet (a number that is not a number, no correct option chosen) is passed
 * on as quiz-core's `validateQuiz` expects to find it (missing, NaN), so the check reports it: such a body is never
 * sent (the editor refuses to save while the check has errors).
 */
export function toInput(draft: Draft): QuizInput {
  const maxAttempts = draft.maxAttempts.trim();
  return {
    name: draft.name,
    description: draft.description,
    chapterId: draft.chapterId,
    timeLimit: whole(draft.timeLimit),
    maxAttempts: maxAttempts === '' ? null : whole(maxAttempts),
    showCorrectAnswers: draft.showCorrectAnswers,
    // A copy kept in the browser before the field existed has none.
    passPercent: whole(draft.passPercent ?? String(PASS_PERCENT_DEFAULT)),
    dueAt: draft.due ? dueInstant(draft.dueDay, draft.dueTime) : null,
    closeAfterDue: draft.due === true && draft.closeAfterDue,
    questions: draft.questions.map(questionInput),
  };
}

const wire = (i: DraftItem) => ({ itemId: i.id, text: i.text });

type WireBase = Pick<QuestionWithKey, 'questionId' | 'questionText' | 'points' | 'subchapterId'>;

/** A question of each type of the form → the API's. */
const TO_WIRE: { readonly [T in QuestionType]: (q: Drafted<T>, base: WireBase) => Stored<T> } = {
  SINGLE_CHOICE: (q, base) => ({
    ...base,
    type: q.type,
    options: q.options.map(wire),
    // None chosen yet is sent empty: a draft may be stored so (QZ-070).
    key: { type: 'SINGLE_CHOICE', correctItemId: q.correct ?? '' },
  }),
  MULTIPLE_CHOICE: (q, base) => ({
    ...base,
    type: q.type,
    options: q.options.map(wire),
    key: {
      type: 'MULTIPLE_CHOICE',
      correctItemIds: q.options.map((o) => o.id).filter((id) => q.correct.includes(id)),
    },
  }),
  OPEN_TEXT: (q, base) => ({
    ...base,
    type: q.type,
    ...(q.placeholder.trim() === '' ? {} : { placeholder: q.placeholder }),
    // A copy kept in the browser before the choice existed has none: off.
    ...(q.requireDiacritics ? { requireDiacritics: true } : {}),
    key: { type: 'OPEN_TEXT', acceptableAnswers: q.answers.map((a) => a.text), exactMatch: q.exactMatch },
  }),
  MATCHING: (q, base) => ({
    ...base,
    type: q.type,
    leftItems: q.pairs.map((p) => wire(p.left)),
    rightItems: [...q.pairs.map((p) => wire(p.right)), ...q.extraRight.map(wire)],
    key: { type: 'MATCHING', correctMatches: Object.fromEntries(q.pairs.map((p) => [p.left.id, p.right.id])) },
  }),
  ORDERING: (q, base) => ({
    ...base,
    type: q.type,
    items: q.items.map(wire),
    key: { type: 'ORDERING', correctOrder: q.items.map((i) => i.id) },
  }),
  TEXTURE_CLICK: (q, base) => ({
    ...base,
    type: q.type,
    modelId: q.modelId,
    textureId: q.textureId,
    key: { type: 'TEXTURE_CLICK', areaId: q.areaId },
  }),
};

function questionInput(q: DraftQuestion): QuestionWithKey {
  const base = {
    questionId: q.uid,
    questionText: q.text,
    points: whole(q.points),
    ...(q.subchapterId ? { subchapterId: q.subchapterId } : {}),
  };
  const convert = TO_WIRE[q.type] as (q: DraftQuestion, base: WireBase) => QuestionWithKey;
  return convert(q, base);
}

/** Item ids are numbered in document order: the server replaces the editor's temporary ones (R41). */
function canonical(quiz: QuizInput | QuizWithAnswers): string {
  let n = 0;
  return JSON.stringify(normalizeQuiz(quiz as Parameters<typeof normalizeQuiz>[0], { makeId: () => `i${n++}` }));
}

/** Whether two bodies (or stored quizzes) hold the same quiz. */
export const sameQuiz = (a: QuizInput | QuizWithAnswers, b: QuizInput): boolean => canonical(a) === canonical(b);

/** A row keeps this one for as long as the form lives, so a save never takes the keyboard from its field. */
export const rowKey = (row: { id: string; key?: string }): string => row.key ?? row.id;

/** The form's data with the ids the server gave to the items of `sent` (QZ-037). */
export function withStoredIds(draft: Draft, sent: QuizInput, stored: QuizWithAnswers): Draft {
  const ids = new Map<unknown, string>();
  sent.questions.forEach((question, i) => {
    for (const [field, items] of Object.entries(question)) {
      if (Array.isArray(items))
        items.forEach((item: { itemId: string }, j) => {
          const saved = stored.questions?.[i] as unknown as
            Record<string, { itemId: string }[] | undefined> | undefined;
          const id = saved?.[field]?.[j]?.itemId;
          if (id) ids.set(item.itemId, id);
        });
    }
  });
  return JSON.parse(JSON.stringify(draft), function (this: { key?: unknown }, name, value: unknown) {
    const id = ids.get(value);
    if (id === undefined || id === value) return value;
    if (name === 'id') this.key ??= value;
    return id;
  }) as Draft;
}

// ---- operations (pure; the form keeps the draft in state) ----

/** The list with the element at `from` moved to `to` (both clamped to the list); the same list when nothing moves. */
export function move<T>(list: readonly T[], from: number, to: number): T[] {
  const target = Math.max(0, Math.min(list.length - 1, to));
  if (from < 0 || from >= list.length || from === target) return [...list];
  const next = [...list];
  const [taken] = next.splice(from, 1);
  next.splice(target, 0, taken!);
  return next;
}

export const without = <T>(list: readonly T[], index: number): T[] => list.filter((_, i) => i !== index);

export const replaceAt = <T>(list: readonly T[], index: number, value: T): T[] =>
  list.map((v, i) => (i === index ? value : v));

/** A copy of a question to put after it: new ids everywhere, the key pointing at the new item ids. */
export function duplicate(q: DraftQuestion): DraftQuestion {
  const fresh = (items: readonly DraftItem[]) => {
    const ids = new Map<string, string>();
    const copy = items.map((i) => {
      const id = newId();
      ids.set(i.id, id);
      return { id, text: i.text };
    });
    return { copy, ids };
  };
  const uid = newId();
  switch (q.type) {
    case 'SINGLE_CHOICE': {
      const { copy, ids } = fresh(q.options);
      return { ...q, uid, options: copy, correct: q.correct === null ? null : (ids.get(q.correct) ?? null) };
    }
    case 'MULTIPLE_CHOICE': {
      const { copy, ids } = fresh(q.options);
      return { ...q, uid, options: copy, correct: q.correct.flatMap((id) => (ids.has(id) ? [ids.get(id)!] : [])) };
    }
    case 'OPEN_TEXT':
      return { ...q, uid, answers: fresh(q.answers).copy };
    case 'MATCHING': {
      const pairs = q.pairs.map((p) => {
        const id = newId();
        return { id, left: { id, text: p.left.text }, right: { id: newId(), text: p.right.text } };
      });
      return { ...q, uid, pairs, extraRight: fresh(q.extraRight).copy };
    }
    case 'ORDERING':
      return { ...q, uid, items: fresh(q.items).copy };
    case 'TEXTURE_CLICK':
      return { ...q, uid };
  }
}

export const newItem = item;

export function newPair(): DraftPair {
  return pair(item(), item());
}

/** QZ-032 over the form's questions (quiz-core's sum: a question without valid points counts 0): "6 otázek · 15 bodů". */
export const totalPoints = (draft: Draft): number => maxScore({ questions: draft.questions.map(questionInput) });
