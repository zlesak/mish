// zlesak/mish#391, #409: a search text is kept within what the API accepts, so a listing never sends a query it refuses
// (400 TOO_BIG). A text pasted from a chapter is the usual long one: it is cut after its last whole word that fits,
// the box keeps what the user wrote, and the page says the search uses only its beginning (@mish/ui SearchNotice).
// Here, next to the generated clients, because the limits are the contract's (query-length.test.ts pins them).

/**
 * common.yaml `SearchText` maxLength: `searchText` of listChapters, listModels and listQuizzes (apps/api queryText(200)).
 * The `name` filters of listChapters and listQuizResults have the same server limit (queryText(200)).
 */
export const MAX_SEARCH_TEXT = 200;
/** search.yaml `q` maxLength (searchChapters, apps/api queryText(500)). */
export const MAX_CONTENT_QUERY = 500;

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
