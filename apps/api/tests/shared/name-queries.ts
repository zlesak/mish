/**
 * The queries of the name searches (SRC-008): each list is tried against one record called `SEARCHED_NAME` – typed
 * without and with diacritics, in any case, with a double, a non-breaking or a decomposed letter.
 */
export const SEARCHED_NAME = 'Srdeční  komora (A+B)*';

export const HITS: readonly string[] = [
  'srdecni',
  'Srdeční',
  'SRDEČNÍ',
  'sRdEcNi',
  'Srdeční'.normalize('NFD'),
  'srdecni komora',
  'srdecni  komora',
  'srdecni\u00a0komora',
  '(a+b)*',
];

/** Characters of regular expressions are text: none of these is in the name. */
export const MISSES: readonly string[] = ['.*.', 'srdecn.', 'komora (a.b)', 'srdecni|komora', 'srdecnikomora'];

/** Only spaces or marks: nothing is left to search for, as with an empty query. */
export const EMPTY_AFTER_FOLDING: readonly string[] = ['   ', '\u00a0', '\u0301', ' \u030c '];
