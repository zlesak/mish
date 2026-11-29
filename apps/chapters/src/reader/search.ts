// Search in a chapter (#48, board KStavy "Hledání v kapitole"): occurrences of the query in the text the reader shows,
// without regard to case and diacritics ("chocholik" finds "chocholík"), as @mish/content normalizes search text.
// Pure over the text pieces of one block (its DOM text nodes, in order), so a match may span inline formatting
// ("cho<b>cho</b>lík") but never two blocks; positions map back to the original pieces for highlighting.
import { normalizeSearchText } from '@mish/content';

export interface TextPosition {
  /** Index of the text piece. */
  piece: number;
  /** UTF-16 offset in that piece. */
  offset: number;
}

export interface TextMatch {
  start: TextPosition;
  end: TextPosition;
}

/** One character of the original text normalized: lower case, without combining marks (may be empty or longer). */
const fold = (char: string) =>
  char
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase();

/** The normalized query, or '' for a blank one (no search). */
export const searchQuery = (query: string): string => normalizeSearchText(query);

/**
 * Non-overlapping occurrences of `query` (normalized by `searchQuery`) in the text of one block given as pieces. Runs
 * of white space count as one space, like in the query.
 */
export function findMatches(pieces: readonly string[], query: string): TextMatch[] {
  const needle = searchQuery(query);
  if (!needle) return [];
  // The folded text and, for every folded UTF-16 unit, where its source character starts and ends.
  let folded = '';
  const from: TextPosition[] = [];
  const to: TextPosition[] = [];
  pieces.forEach((text, piece) => {
    for (let offset = 0; offset < text.length;) {
      const char = String.fromCodePoint(text.codePointAt(offset)!);
      const end = offset + char.length;
      let out = /\s/u.test(char) ? ' ' : fold(char);
      if (out === ' ' && (folded.endsWith(' ') || folded === '')) out = '';
      for (let i = 0; i < out.length; i++) {
        folded += out[i];
        from.push({ piece, offset });
        to.push({ piece, offset: end });
      }
      offset = end;
    }
  });
  const matches: TextMatch[] = [];
  for (let at = folded.indexOf(needle); at >= 0; at = folded.indexOf(needle, at + needle.length))
    matches.push({ start: from[at]!, end: to[at + needle.length - 1]! });
  return matches;
}
