import { useEffect, useState } from 'react';
import { useListGroups } from '@mish/api-client/courses';

/** Groups per page of a group picker (the select of the access form holds up to 100). */
export const GROUP_PICKER_SIZE = 20;

/** Groups by a part of their name (`listGroups`, the caller's own or all for an admin), debounced; first page when empty. */
export function useGroupSearch(query: string, enabled: boolean) {
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  return useListGroups({ size: GROUP_PICKER_SIZE, ...(debounced ? { name: debounced } : {}) }, { query: { enabled } });
}
