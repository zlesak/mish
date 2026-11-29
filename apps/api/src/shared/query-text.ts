import { z } from 'zod';

// Text from a query string that ends up in a Mongo `$regex` (DEVCR-M2-9 MINOR-1). One place for both halves, used by
// every list and search of the API (chapters, models, search, users):
// - `queryText` refuses control characters other than whitespace (NUL, ESC, DEL, C1) at the request edge: 400
//   REQUEST_INVALID naming the parameter, issue code INVALID_FORMAT. Refused, not stripped: no text a user types holds
//   them, so silently changing the query would only hide a broken client. Tab and line breaks are whitespace and stay.
// - `literalRegex` escapes the text so it matches literally (SRC-002), and writes any control character as a `\xNN`
//   escape, so no caller (validated or not) can put a raw NUL into a pattern, which Mongo refuses (that was the 500).

/** Control characters (Unicode Cc: C0, DEL, C1) are refused, except the whitespace ones (tab, LF, VT, FF, CR). */
const NO_CONTROL = /^(?:[\t\n\v\f\r]|\P{Cc})*$/u;

/** A free-text query parameter of at most `max` characters, without control characters. */
export const queryText = (max: number) => z.string().max(max).regex(NO_CONTROL, 'control character');

/** `text` as a regex that matches it literally; control characters as `\xNN`. */
export function literalRegex(text: string): string {
  return text
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\p{Cc}/gu, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`);
}
