import { QUIZ_LIMITS } from '../limits/index.js';

/** Code points of `s`, but stops counting past `max + 1` (CPU bound on hostile strings). */
export function codePointsOver(s: string, max: number): boolean {
  if (s.length <= max) return false;
  if (s.length > 2 * max) return true;
  let n = 0;
  for (const _ of s) if (++n > max) return true;
  return false;
}

/**
 * `s` without the characters a reader cannot see that come along with text pasted from Word or a web page: soft hyphen,
 * zero-width space, non-joiner and joiner, direction marks, embeddings and isolates, word joiner and invisible operators,
 * combining grapheme joiner, byte order mark (#739). For comparing only: what somebody wrote is stored and shown as
 * written (joiners shape emoji and some scripts). The searches drop the same ones;
 * tools/guards/tests/invisible-characters.test.ts names them and keeps the lists equal.
 */
export const withoutInvisible = (s: string): string => s.replace(INVISIBLE, '');
// Alternatives, not one class: the joiners would combine with their neighbours inside it.
const INVISIBLE =
  /\u00AD|\u034F|\u200B|\u200C|\u200D|\u200E|\u200F|[\u202A-\u202E]|[\u2060-\u2064]|[\u2066-\u2069]|\uFEFF/g;

export const isString = (v: unknown): v is string => typeof v === 'string';
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const own = (o: object, k: string): boolean => Object.hasOwn(o, k);
export const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
/** A date-time with its zone (`Z` or an offset): without one the instant would be a guess. */
export const isInstant = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(Z|[+-]\d{2}:\d{2})$/.test(v)) return false;
  // NaN for what is no date, which is in no range.
  const year = new Date(v).getUTCFullYear();
  return year >= QUIZ_LIMITS.dueYearMin && year <= QUIZ_LIMITS.dueYearMax;
};
