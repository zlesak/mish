// Search normalization with a way back (PV-11, #53, SRC-023): the normalized text (no diacritics, lower case, white
// space collapsed to single spaces, trimmed, invisible characters of pasted text dropped) together with a map from its
// UTF-16 offsets to the offsets of the original text, so a match found in the normalized text is highlighted on the same
// letters of the original.
//
// The text is normalized one code point at a time (`foldSearchChar`). That equals normalizing the whole string except
// for the one context-dependent lower-casing of JavaScript, the Greek final sigma ("Σ" is always "σ" here); the
// reader's in-chapter search (apps/chapters reader/search.ts) folds with the same function.

/**
 * Breakpoints of the map as a flat list of pairs `[normalized offset, original offset, …]`, sorted, the first at 0.
 * Between two breakpoints offsets grow together by one; a new pair starts wherever they stop doing so (a dropped mark,
 * a collapsed run of white space, a letter that decomposes into more units). The last pair is `[text length, end]`:
 * where the original text ends after its last letter (trailing white space excluded). Plain Czech text with
 * precomposed letters and single spaces has just two pairs.
 */
export type OffsetMap = readonly number[];

export interface NormalizedText {
  text: string;
  map: OffsetMap;
}

const WHITE = /\s/u;
/**
 * What leaves no trace: combining marks (the combining grapheme joiner U+034F is one), and the characters that pasted
 * text carries unseen: soft hyphen, zero-width space and joiners, direction marks, embeddings and isolates, word joiner
 * and invisible operators, byte order mark. The invisible ones are also listed in packages/quiz-core
 * src/shared/text.ts (comparing open answers) and packages/ui src/internal/normalize.ts; tools/guards keeps them equal.
 */
const DROPPED = /[\p{M}\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+/gu;

/** One code point folded: NFD, `DROPPED` removed, lower case. ASCII takes the short way. */
export function foldSearchChar(char: string): string {
  const code = char.charCodeAt(0);
  if (code < 0x80) return code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 32) : char;
  return char.normalize('NFD').replace(DROPPED, '').toLowerCase();
}

/** `text` normalized for search, with the map of its offsets back to `text`. */
export function normalizeWithMap(text: string): NormalizedText {
  let out = '';
  const map: number[] = [];
  /** Original offset the next normalized unit would have if it continued the current run. */
  let expected = -1;
  /** End (in `text`) of the last letter written, with the marks that followed it. */
  let end = 0;
  let lastIsSpace = true; // nothing written yet counts as a space: leading white space is dropped
  const push = (unit: string, from: number) => {
    if (from !== expected) map.push(out.length, from);
    out += unit;
    expected = from + 1;
  };
  for (let offset = 0; offset < text.length;) {
    const code = text.codePointAt(offset)!;
    const char = String.fromCodePoint(code);
    const next = offset + char.length;
    const folded = foldSearchChar(char);
    if (folded === '') {
      // A dropped mark belongs to the letter before it.
      if (!lastIsSpace) end = next;
    } else {
      // A letter that stays as it is (an emoji, "ﬁ") or folds to one unit maps unit by unit; any other (it expands,
      // shrinks, or an astral letter changes case) maps every unit to its start, so a range never splits it.
      const same = folded === char || (char.length === 1 && folded.length === 1);
      for (let i = 0; i < folded.length; i++) {
        const unit = folded[i]!;
        const at = same ? offset + i : offset;
        if (WHITE.test(unit)) {
          if (!lastIsSpace) {
            push(' ', at);
            lastIsSpace = true;
          }
        } else {
          push(unit, at);
          lastIsSpace = false;
          end = next;
        }
      }
    }
    offset = next;
  }
  if (out.endsWith(' ')) {
    out = out.slice(0, -1);
    // A breakpoint that started at the dropped space goes with it.
    if (map.length >= 2 && map[map.length - 2] === out.length) map.length -= 2;
  }
  map.push(out.length, end);
  return { text: out, map };
}

/** Index of the last pair whose normalized offset is ≤ `at` (binary search over the pairs). */
function pairAt(map: OffsetMap, at: number): number {
  let lo = 0;
  let hi = map.length / 2 - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (map[mid * 2]! <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Original offset where the normalized unit `at` comes from (`at` = text length gives the end). */
function from(map: OffsetMap, at: number): number {
  const pair = pairAt(map, at);
  return map[pair * 2 + 1]! + (at - map[pair * 2]!);
}

/**
 * The original range `[start, end)` of the normalized range `[start, end)` of a text of `length` units: from the
 * start of the letter of the first unit to the end of the letter of the last one, with the marks that follow it.
 */
export function originalRange(
  map: OffsetMap,
  length: number,
  start: number,
  end: number,
): { start: number; end: number } {
  const first = from(map, start);
  const lastStart = from(map, end - 1);
  // The letter of the last unit ends where the next unit of another letter starts (or at the end of the text).
  let next = end;
  while (next < length && from(map, next) === lastStart) next++;
  return { start: first, end: from(map, next) };
}
