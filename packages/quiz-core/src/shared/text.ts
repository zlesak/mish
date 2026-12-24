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
 * zero-width space, non-joiner and joiner, word joiner, byte order mark (#739). For comparing only: what somebody wrote
 * is stored and shown as written (joiners shape emoji and some scripts).
 */
export const withoutInvisible = (s: string): string => s.replace(/\u00AD|\u200B|\u200C|\u200D|\u2060|\uFEFF/g, '');

export const isString = (v: unknown): v is string => typeof v === 'string';
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const own = (o: object, k: string): boolean => Object.hasOwn(o, k);
export const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
