// normalizeQuiz: the step before validation on every save (M3-4) – ids, tidy texts, a whitelist of known fields.
// - questionId (QZ-025/026/027): a valid id is kept, a missing, malformed or reserved (isValidId) or repeated one is minted.
// - itemId (R41, main 30. 11.): kept ONLY when the same question (by questionId) of the stored previous version has
//   it; every other id (new quiz, the editor's temporary id) is minted by the server and the key is remapped. Ids a
//   client chose could follow the correct order (i1, i2, i3) and give the ordering key away despite shuffling (S2).
// - QZ-022 + R40 (main 30. 11.): accepted open answers are trimmed, empty ones dropped; duplicates merge into the
//   first one – case-insensitively when exactMatch is false, only when identical when exactMatch is true.
// - areaId (the texture key, QZ-048) is trimmed.
// The input has passed the contract's shape check, but nothing here throws on garbage: validateQuiz reports it.
import { isValidId } from '../limits/index.js';
import { isInstant, isRecord, isString, withoutInvisible } from '../shared/text.js';
import {
  isQuestionType,
  type NormalizedQuiz,
  type Question,
  type QuestionType,
  type Quiz,
  type QuizInput,
} from '../types/index.js';

export interface NormalizeOptions {
  /**
   * A new opaque id. It MUST be random and non-monotonic (R41, DEVCR MAJOR-3): ids are minted in author order, so a
   * time-ordered or sequential id (Mongo ObjectId, ULID, UUIDv7, a counter) would let a student sort the shuffled
   * items by id and get the author order back – for ordering questions that is the key (QZ-017). Use e.g.
   * `crypto.randomUUID()` or `randomBytes(16).toString('base64url')`. It must pass `isValidId`; a function that
   * keeps returning taken or invalid ids is a programming error (throws).
   */
  readonly makeId: () => string;
  /** The stored version when updating: its itemIds survive (R41). */
  readonly previous?: Quiz | null;
}

/**
 * Comparison form of an open answer (ASM-034/035): no invisible characters, every kind of space (`Zs`, e.g. the no-break
 * one) as a plain space – their number stays –, NFC, trimmed; lower case unless exact.
 */
export const foldAnswer = (s: string, exact: boolean): string => {
  // Removed first: one between a letter and its combining accent must not keep NFC from joining them.
  const t = withoutInvisible(s)
    .replace(/\p{Zs}/gu, ' ')
    .normalize('NFC')
    .trim();
  return exact ? t : t.toLowerCase();
};

/**
 * A text without the accents of its Latin and Greek letters (the combining diacritical marks U+0300–U+036F of the
 * decomposed form). Elsewhere a mark makes another letter or sign (й is not и, ≠ is not =); so does a letter with no
 * decomposed form (ł, ø, đ, ß), which therefore stays.
 */
export const withoutDiacritics = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/([\p{Script=Latin}\p{Script=Greek}])[\u0300-\u036f]+/gu, '$1')
    .normalize('NFC');

/** How an open answer meets the accepted ones. `spellings`: those it differs from only in diacritics. */
export type OpenAnswerMatch =
  { readonly kind: 'same' | 'none' } | { readonly kind: 'diacritics'; readonly spellings: readonly string[] };

/**
 * The one comparison of an open answer (ASM-034/035/094): grading (attempt and trial) and what a result says of it.
 * An answer equal to any accepted one is `same`, also where another accepted one differs from it only in diacritics.
 * Case and spaces are judged as `foldAnswer` does, with or without diacritics.
 */
export function matchOpenAnswer(text: string, accepted: readonly string[], exact: boolean): OpenAnswerMatch {
  const given = foldAnswer(text, exact);
  if (accepted.some((a) => foldAnswer(a, exact) === given)) return { kind: 'same' };
  const bare = withoutDiacritics(given);
  const spellings = accepted.filter((a) => withoutDiacritics(foldAnswer(a, exact)) === bare);
  return spellings.length > 0 ? { kind: 'diacritics', spellings } : { kind: 'none' };
}

const trimmed = (v: unknown): unknown => (isString(v) ? v.trim() : v);

type Rec = Record<string, unknown>;

/** QZ-022 + R40. Non-strings are kept so that validation can report them. */
export function tidyAcceptableAnswers(answers: unknown, exactMatch: unknown): unknown {
  if (!Array.isArray(answers)) return answers;
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const a of answers) {
    if (!isString(a)) {
      out.push(a);
      continue;
    }
    const t = a.trim();
    if (withoutInvisible(t).trim() === '') continue;
    const k = foldAnswer(t, exactMatch !== false);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

function fresh(makeId: () => string, used: Set<string>): string {
  for (let tries = 0; tries < 100; tries++) {
    const id = makeId();
    if (!isValidId(id)) throw new Error('makeId must return a valid, non-reserved id (isValidId)');
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
  throw new Error('makeId keeps returning ids already taken; it must be random');
}

/** The item lists of each type. */
const ITEM_FIELDS: Readonly<Record<QuestionType, readonly string[]>> = {
  SINGLE_CHOICE: ['options'],
  MULTIPLE_CHOICE: ['options'],
  OPEN_TEXT: [],
  MATCHING: ['leftItems', 'rightItems'],
  ORDERING: ['items'],
  TEXTURE_CLICK: [],
};

/** The key of a known type as a whitelist copy, its item ids remapped. */
function normalizeKey(type: QuestionType, key: Rec, map: (field: string, v: unknown) => unknown): Rec {
  const mapAll = (field: string, v: unknown): unknown => (Array.isArray(v) ? v.map((x) => map(field, x)) : v);
  switch (type) {
    case 'SINGLE_CHOICE':
      return { correctItemId: map('options', key['correctItemId']) };
    case 'MULTIPLE_CHOICE':
      return { correctItemIds: mapAll('options', key['correctItemIds']) };
    case 'ORDERING':
      return { correctOrder: mapAll('items', key['correctOrder']) };
    case 'MATCHING': {
      const m = key['correctMatches'];
      return {
        correctMatches: isRecord(m)
          ? Object.fromEntries(Object.entries(m).map(([l, r]) => [map('leftItems', l), map('rightItems', r)]))
          : m,
      };
    }
    case 'OPEN_TEXT':
      return {
        acceptableAnswers: tidyAcceptableAnswers(key['acceptableAnswers'], key['exactMatch']),
        exactMatch: key['exactMatch'],
      };
    case 'TEXTURE_CLICK': {
      const a = key['areaId'];
      return { areaId: isString(a) ? a.trim() : a };
    }
  }
}

function normalizeQuestion(q: Rec, questionId: string, opts: NormalizeOptions, prevQ: Question | undefined): Rec {
  const type = q['type'];
  const out: Rec = { questionId, type, questionText: trimmed(q['questionText']), points: q['points'] };
  // QZ-094: whether the chapter still has it is not the quiz's rule, so only the shape of an id is looked at.
  if (isValidId(q['subchapterId'])) out['subchapterId'] = q['subchapterId'];
  const keep = new Set<string>();
  if (prevQ)
    for (const f of Object.values(ITEM_FIELDS).flat()) {
      const list = (prevQ as unknown as Rec)[f];
      if (Array.isArray(list)) for (const it of list as { itemId: string }[]) keep.add(it.itemId);
    }
  const used = new Set<string>();
  // One remap per column: a temporary id means the item of that column with it (first occurrence wins).
  const remaps: Record<string, Map<string, string>> = {};
  // Known types only: a type such as `constructor` must not reach Object.prototype (DEVCR MAJOR-1).
  const fields = isQuestionType(type) ? ITEM_FIELDS[type] : [];
  for (const field of fields) {
    const list = q[field];
    const remap = new Map<string, string>();
    remaps[field] = remap;
    if (!Array.isArray(list)) {
      out[field] = list;
      continue;
    }
    out[field] = list.map((item: unknown) => {
      if (!isRecord(item)) return item;
      const raw = item['itemId'];
      let id: string;
      if (isValidId(raw) && keep.has(raw) && !used.has(raw)) {
        id = raw;
        used.add(id);
      } else id = fresh(opts.makeId, used);
      if (isString(raw) && !remap.has(raw)) remap.set(raw, id);
      return { itemId: id, text: trimmed(item['text']) };
    });
  }
  const map = (field: string, v: unknown): unknown => (isString(v) ? (remaps[field]?.get(v) ?? v) : v);
  if (type === 'OPEN_TEXT') {
    // A hint of nothing to see is no hint; what is written is kept as written.
    const hint = trimmed(q['placeholder']);
    if (isString(hint) && withoutInvisible(hint).trim() !== '') out['placeholder'] = hint;
    // QZ-092: off is the same as not said, so it is not kept.
    if (q['requireDiacritics'] === true) out['requireDiacritics'] = true;
  }
  const key = q['key'];
  out['key'] = isRecord(key) && isQuestionType(type) ? normalizeKey(type, key, map) : key;
  if (type === 'TEXTURE_CLICK') {
    out['modelId'] = q['modelId'];
    out['textureId'] = q['textureId'];
  }
  return out;
}

/**
 * Normalized copy of `input` (never mutates it). The result is still unvalidated: pass it to validateQuiz (or use
 * parseQuiz, which does both). Unknown fields are dropped.
 */
export function normalizeQuiz(input: QuizInput, opts: NormalizeOptions): NormalizedQuiz {
  // A body that is not an object stays as it is: validateQuiz reports QUIZ_INVALID (DEVCR MAJOR-1).
  if (!isRecord(input)) return input as NormalizedQuiz;
  const i = input as unknown as Rec;
  const questions = i['questions'];
  const usedQ = new Set<string>();
  // One lookup per question (a hostile body may hold many questions; validation reports the count later).
  const previous = new Map((opts.previous?.questions ?? []).map((p) => [p.questionId, p]));
  // Without one: what the quiz already has, so an update that does not say it changes nothing.
  const passPercent = i['passPercent'] ?? opts.previous?.passPercent;
  // QZ-093: `null` takes the date away; only a body that does not say keeps it.
  const dueAt = i['dueAt'] === undefined ? opts.previous?.dueAt : i['dueAt'];
  const closeAfterDue = i['closeAfterDue'] ?? opts.previous?.closeAfterDue;
  const out: NormalizedQuiz = {
    name: trimmed(i['name']),
    description: trimmed(i['description'] ?? ''),
    chapterId: i['chapterId'] ?? null,
    timeLimit: i['timeLimit'],
    maxAttempts: i['maxAttempts'] ?? null,
    showCorrectAnswers: i['showCorrectAnswers'] ?? false,
    questions: Array.isArray(questions)
      ? questions.map((q: unknown) => {
          if (!isRecord(q)) return q;
          const raw = q['questionId'];
          let id: string;
          if (isValidId(raw) && !usedQ.has(raw)) {
            id = raw;
            usedQ.add(raw);
          } else id = fresh(opts.makeId, usedQ);
          return normalizeQuestion(q, id, opts, previous.get(id));
        })
      : questions,
    ...(passPercent === undefined ? {} : { passPercent }),
    // Without a date there is nothing to close by.
    ...(dueAt === undefined || dueAt === null
      ? {}
      : {
          dueAt: isInstant(dueAt) ? new Date(dueAt).toISOString() : dueAt,
          ...(closeAfterDue === true ? { closeAfterDue } : {}),
        }),
  };
  return out;
}
