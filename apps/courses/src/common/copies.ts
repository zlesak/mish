import type { QueryClient } from '@tanstack/react-query';
import {
  getGetCourseQueryKey,
  getGetGroupQueryKey,
  getListCoursesQueryKey,
  getListGroupsQueryKey,
} from '@mish/api-client/courses';

// The cached copies of courses and groups that a write makes old. A list key without parameters covers every page.

export const reloadCourse = (client: QueryClient, id: string) =>
  client.invalidateQueries({ queryKey: getGetCourseQueryKey(id) });

export const reloadCourseLists = (client: QueryClient) =>
  client.invalidateQueries({ queryKey: getListCoursesQueryKey() });

/** #559: a page not on screen must not show its old copy while it reads again. */
export function dropCourseCopies(client: QueryClient, id?: string): void {
  if (id) client.removeQueries({ queryKey: getGetCourseQueryKey(id), exact: true, type: 'inactive' });
  client.removeQueries({ queryKey: getListCoursesQueryKey(), type: 'inactive' });
}

export const reloadGroup = (client: QueryClient, id: string) =>
  client.invalidateQueries({ queryKey: getGetGroupQueryKey(id) });

export const reloadGroupLists = (client: QueryClient) =>
  client.invalidateQueries({ queryKey: getListGroupsQueryKey() });

/** #559: as `dropCourseCopies`, for the listing of groups. */
export const dropGroupLists = (client: QueryClient) =>
  client.removeQueries({ queryKey: getListGroupsQueryKey(), type: 'inactive' });
