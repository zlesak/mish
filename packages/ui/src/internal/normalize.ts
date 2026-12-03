/** Lower case, without diacritics, whitespace collapsed: the same rule as `normalizeSearchText` of `@mish/content`. */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}
