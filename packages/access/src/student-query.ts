/** The least a search may be (R61): 3 characters, counted as the server measures them. */
export const MIN_STUDENT_QUERY = 3;

/**
 * What the server's search drops: combining marks and the invisible characters of pasted text
 * (tools/guards/tests/invisible-characters.test.ts keeps the lists equal).
 */
const DROPPED = /[\p{M}\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]+/gu;

/**
 * Length of the query as the server counts it (AUTH-026, the `q` of `searchStudents` normalized as for the search):
 * without what is dropped, a run of white space as one space, trimmed.
 */
export const studentQueryLength = (query: string): number =>
  [...query.normalize('NFD').replace(DROPPED, '').replace(/\s+/gu, ' ').trim()].length;

/** Is the query long enough to ask the API (a shorter one is a 400, so it is never sent). */
export const isSearchable = (query: string): boolean => studentQueryLength(query) >= MIN_STUDENT_QUERY;
