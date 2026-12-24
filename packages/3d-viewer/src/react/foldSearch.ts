/**
 * Case- and diacritics-insensitive form for the search ("krcek" finds "Krček"), without the invisible characters of
 * pasted text. Other packages list the same characters; tools/guards/tests/invisible-characters.test.ts keeps them equal.
 */
export const foldSearch = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\p{M}\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+/gu, '')
    .toLocaleLowerCase('cs');
