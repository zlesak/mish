/**
 * Lower case, without diacritics and invisible characters, whitespace collapsed: the rule of `normalizeSearchText` of `@mish/content`, except
 * that this one lower-cases the whole string, so a word-final "Σ" becomes "ς" here and "σ" there (PV-11 folds per
 * character). Harmless: the combo box normalizes both its options and the typed text here, never against the API.
 * The invisible characters are also listed in packages/content src/text/normalize.ts and packages/quiz-core
 * src/shared/text.ts; tools/guards keeps them equal.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\p{M}\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}
