// zlesak/mish#391, #409: a search text is kept within what the API accepts, so a listing never sends a query it refuses
// (400 TOO_BIG). A text pasted from a chapter is the usual long one: it is cut after its last whole word that fits,
// the box keeps what the user wrote, and the page says the search uses only its beginning (@mish/ui SearchNotice).
// Here, next to the generated clients, because the limits are the contract's: each constant is a maxLength of docs/api
// as orval generates it (#414), and apps/api query-text-contract.test.ts fails when the server's limit differs.
import { listChaptersQuerySearchTextMax } from './generated/chapters.zod';
import { searchChaptersQueryQMax } from './generated/search.zod';
import { listUsersQueryQMax } from './generated/users.zod';

/**
 * common.yaml `QueryText` maxLength (200): `searchText` of listChapters, listModels and listQuizzes, and the `name`,
 * `creatorName` and `modelName` filters of the listings (query-length.test.ts pins that they share it).
 */
export const MAX_SEARCH_TEXT: number = listChaptersQuerySearchTextMax;
/** search.yaml `q` maxLength (500, searchChapters). */
export const MAX_CONTENT_QUERY: number = searchChaptersQueryQMax;
/** users.yaml `q` maxLength (100): listUsers, searchStudents and searchTeachers (the person pickers). */
export const MAX_USER_QUERY: number = listUsersQueryQMax;

export interface ShortenedQuery {
  /** The trimmed text (SRC-013), at most `max` UTF-16 units like the API counts. */
  text: string;
  /** The text was longer than `max` and was cut: tell the user. */
  shortened: boolean;
}

/**
 * The text to search for: trimmed, and if still over `max`, cut after the last whole word that fits. One word longer
 * than half of `max` before the cut is cut hard at `max` instead (keeping only a short first word would lose more of
 * the query); a hard cut never splits a surrogate pair.
 */
export function shortenQuery(query: string, max: number): ShortenedQuery {
  const text = query.trim();
  if (text.length <= max) return { text, shortened: false };
  // The first `max + 1` units: a whitespace at index `max` means the word before it ends exactly at the limit.
  const head = text.slice(0, max + 1);
  let boundary = -1;
  for (let i = head.length - 1; i >= 0; i--)
    if (/\s/.test(head[i]!)) {
      boundary = i;
      break;
    }
  if (boundary >= max / 2) return { text: text.slice(0, boundary).trimEnd(), shortened: true };
  const hard = text.slice(0, max);
  return { text: /[\uD800-\uDBFF]$/.test(hard) ? hard.slice(0, -1) : hard, shortened: true };
}
