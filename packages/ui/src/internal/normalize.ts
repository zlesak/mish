/**
 * Lower case, without diacritics and invisible characters, whitespace collapsed: the rule of `normalizeSearchText` of
 * `@mish/content`, which the server searches by. The final sigma is folded to "σ" as there (that one lower-cases per
 * character, lower-casing the whole string makes "ς" of a word-final "Σ"), so what the server finds is not left out here.
 * The invisible characters are listed in other places too; tools/guards/tests/invisible-characters.test.ts
 * names and keeps them equal.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\p{M}\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+/gu, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .replace(/\s+/gu, ' ')
    .trim();
}
