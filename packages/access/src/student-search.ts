import { useEffect, useState } from 'react';
import { MAX_USER_QUERY, shortenQuery } from '@mish/api-client';
import { useSearchStudents } from '@mish/api-client/users';
import { isSearchable } from './student-query';

export { isSearchable, MIN_STUDENT_QUERY, studentQueryLength } from './student-query';

/**
 * Students found by name or login (`searchStudents`, ≤ 20, teacher and admin). Debounced; nothing is asked for before
 * the query is searchable and `enabled`. A query over the API's 100 characters is cut silently after its last whole
 * word that fits (#415); the field keeps what the user wrote.
 */
export function useStudentSearch(query: string, enabled: boolean) {
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(shortenQuery(query, MAX_USER_QUERY).text), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const result = useSearchStudents({ q: debounced }, { query: { enabled: enabled && isSearchable(debounced) } });
  return { ...result, searchable: isSearchable(query) };
}
