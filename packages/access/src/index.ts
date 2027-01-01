/**
 * @mish/access (#381): what a chapter's access and a course's access share. The form itself is the entry
 * `@mish/access/form` (default export, loaded lazily when "Přidat zpřístupnění" is first opened); this entry holds the
 * small helpers the remotes import statically (the publish dialog of a chapter, the members of a group, the owners of
 * a course) and what their lists do alike: a write confirmed after a lost answer, the focus after a removed row
 * (#1012). Bundled into each remote that uses it; never an MF shared module.
 */
export { confirmedWrite, useConfirmedWrite, type ConfirmedWrite } from './confirmed-write';
export { GROUP_PICKER_SIZE, useGroupSearch } from './group-search';
export { intervalToUtc, type IntervalResult } from './interval';
export { useListFocus, type Removed } from './list-focus';
export { isSearchable, MIN_STUDENT_QUERY, studentQueryLength, useStudentSearch } from './student-search';
export { unfinishedDates } from './unfinished-dates';
