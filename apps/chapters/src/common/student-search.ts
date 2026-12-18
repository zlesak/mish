import { useEffect, useState } from 'react';
import { shortenQuery } from '@mish/api-client';
import { useSearchStudents } from '@mish/api-client/users';
import { searchStudentsQueryQMax } from '@mish/api-client/users/zod';

/** The least a search may be (R61): 3 characters after trimming and dropping diacritics, as the server measures it. */
export const MIN_STUDENT_QUERY = 3;

/** Length of the query as the server counts it (AUTH-026): combining marks do not count. */
export const studentQueryLength = (query: string): number =>
  [...query.normalize('NFD').replace(/\p{M}/gu, '').trim()].length;

/** Is the query long enough to ask the API (a shorter one is a 400, so it is never sent). */
export const isSearchable = (query: string): boolean => studentQueryLength(query) >= MIN_STUDENT_QUERY;

/**
 * Students found by name or login (`searchStudents`, ≤ 20, teacher and admin). Debounced; nothing is asked for before
 * the query is searchable and `enabled`. A query over the API's 100 characters is cut silently after its last whole
 * word that fits (#415); the field keeps what the user wrote.
 */
export function useStudentSearch(query: string, enabled: boolean) {
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(shortenQuery(query, searchStudentsQueryQMax).text), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const result = useSearchStudents({ q: debounced }, { query: { enabled: enabled && isSearchable(debounced) } });
  return { ...result, searchable: isSearchable(query) };
}
