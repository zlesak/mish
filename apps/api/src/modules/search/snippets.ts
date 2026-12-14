import { normalizeWithMap, originalRange, type NormalizedText } from '@mish/content';
import type { SearchPart } from './search-entry';

/** SRC-022: at most this many snippets per chapter, one per part (subchapter), in document order. */
export const MAX_SNIPPETS = 3;
/** SRC-022: a snippet's text, the "…" marks included (search.yaml `SearchSnippet.text` maxLength). */
export const SNIPPET_LENGTH = 160;
/** search.yaml `SearchSnippet.highlights` maxItems. */
export const MAX_HIGHLIGHTS = 20;

const ELLIPSIS = '…';

export interface Highlight {
  start: number;
  length: number;
}

/** search.yaml `SearchSnippet`: plain text and highlights as UTF-16 offsets into it, never markup (SRC-023, S8). */
export interface SearchSnippet {
  subchapterId: string | null;
  text: string;
  highlights: Highlight[];
}

const isWhite = (char: string | undefined) => char !== undefined && /\s/u.test(char);
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

type Range = { start: number; end: number };

/**
 * Original ranges of the occurrences of `words` in a segment that start before `until` (original offset), sorted;
 * each word's occurrences do not overlap. Stops at `until`, so only what the window shows is computed (MINOR-3).
 */
function occurrencesBefore(normalized: NormalizedText, words: readonly string[], until: number): Range[] {
  const { text, map } = normalized;
  const found: Range[] = [];
  for (const word of words) {
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
      const range = originalRange(map, text.length, at, at + word.length);
      if (range.start >= until) break;
      found.push(range);
    }
  }
  return found.sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The original range of the first occurrence of any of `words`, or null. */
function firstOccurrence(normalized: NormalizedText, words: readonly string[]): Range | null {
  let best = -1;
  let length = 0;
  for (const word of words) {
    const at = normalized.text.indexOf(word);
    if (at >= 0 && (best < 0 || at < best || (at === best && word.length > length))) {
      best = at;
      length = word.length;
    }
  }
  return best < 0 ? null : originalRange(normalized.map, normalized.text.length, best, best + length);
}

/**
 * The window of `original` around the occurrence `[from, to)`: at most SNIPPET_LENGTH with its "…" marks, the
 * occurrence in its first third, both ends moved to word boundaries where the window has one (a word longer than the
 * window is cut), never inside a surrogate pair.
 */
function windowAround(original: string, from: number, to: number): { start: number; end: number } {
  const room = SNIPPET_LENGTH - 2 * ELLIPSIS.length;
  let start: number;
  let end: number;
  if (to - from >= room) {
    start = from;
    end = from + room;
  } else {
    start = Math.max(0, from - Math.floor((room - (to - from)) / 3));
    end = Math.min(original.length, start + room);
    start = Math.max(0, end - room);
  }
  if (start > 0 && !isWhite(original[start - 1])) {
    for (let i = start; i < from; i++)
      if (isWhite(original[i])) {
        start = i + 1;
        break;
      }
  }
  if (end < original.length && !isWhite(original[end])) {
    for (let i = end - 1; i >= to; i--)
      if (isWhite(original[i])) {
        end = i;
        break;
      }
  }
  if (start < original.length && isLowSurrogate(original.charCodeAt(start))) start++;
  if (end < original.length && end > start && isLowSurrogate(original.charCodeAt(end))) end--;
  while (start < end && isWhite(original[start])) start++;
  while (end > start && isWhite(original[end - 1])) end--;
  return { start, end };
}

function snippetOf(part: SearchPart, words: readonly string[]): SearchSnippet | null {
  // The offset map of this one segment (≤ SEGMENT_LENGTH), made now: it is never stored (DEVCR-PV-11 MAJOR-1).
  const normalized = normalizeWithMap(part.original);
  const first = firstOccurrence(normalized, words);
  if (first === null) return null;
  const { start, end } = windowAround(part.original, first.start, first.end);
  const found = occurrencesBefore(normalized, words, end);
  const prefix = start > 0 || part.lead === true ? ELLIPSIS : '';
  const suffix = end < part.original.length || part.trail === true ? ELLIPSIS : '';
  const highlights: Highlight[] = [];
  let covered = -1; // snippet offset up to which highlights already reach
  for (const occurrence of found) {
    const from = Math.max(occurrence.start, start);
    const to = Math.min(occurrence.end, end);
    if (from >= to) continue;
    const s = from - start + prefix.length;
    const e = to - start + prefix.length;
    const last = highlights[highlights.length - 1];
    if (last !== undefined && s < covered) {
      // Overlapping words ("kost" in "kostní") become one highlight.
      if (e > covered) {
        last.length = e - last.start;
        covered = e;
      }
      continue;
    }
    if (highlights.length === MAX_HIGHLIGHTS) break;
    highlights.push({ start: s, length: e - s });
    covered = e;
  }
  return { subchapterId: part.subchapterId, text: prefix + part.original.slice(start, end) + suffix, highlights };
}

/**
 * SRC-022/023: snippets of one chapter for the normalized query `words` — of the first MAX_SNIPPETS subchapters (and
 * the text before them) that contain any of the words, the first matching segment of each, as a window around its
 * first occurrence with every occurrence in it highlighted. Pure: the caller passes only segments of chapters the user
 * may read (SRC-024). An entry without parts (written before PV-11, or too big for them) has no snippets.
 */
export function snippetsOf(parts: readonly SearchPart[] | undefined, words: readonly string[]): SearchSnippet[] {
  const snippets: SearchSnippet[] = [];
  if (words.length === 0) return snippets;
  for (const part of parts ?? []) {
    const last = snippets[snippets.length - 1];
    // Segments of one subchapter are adjacent: once it has its snippet, its later segments are skipped.
    if (last !== undefined && last.subchapterId === part.subchapterId) continue;
    const snippet = snippetOf(part, words);
    if (snippet !== null) snippets.push(snippet);
    if (snippets.length === MAX_SNIPPETS) break;
  }
  return snippets;
}
