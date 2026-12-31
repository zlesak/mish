import { useEffect, useState } from 'react';
import { isApiError } from '@mish/api-client';
import type { Course } from '@mish/api-client/courses';
import { useViewer } from './common/viewer';

/** A course that is not there for this user: unknown, a draft or one without a readable chapter for a student (D7). */
export const isCourseMissing = (error: unknown) => isApiError(error) && [400, 403, 404, 410].includes(error.status);

/**
 * May edit the course, its owners, access and delete it (permissions.yaml course.edit-own / manage-owners /
 * grant-access / delete): an owner teacher, or an admin. The controls exist only for them; the API decides anyway.
 */
export function useCourseManager(): (course: Pick<Course, 'ownerIds'>) => boolean {
  const viewer = useViewer();
  return (course) => {
    if (!viewer.user) return false;
    return viewer.isAdmin || (viewer.isTeacher && course.ownerIds.includes(viewer.user.id));
  };
}

const SEARCH_DELAY_MS = 250;

/** `value` trimmed, once it has stopped changing for a moment (searches ask the server after typing pauses). */
export function useDebounced(value: string): string {
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return debounced;
}
