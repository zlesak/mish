// The course's grants as the editor reads them, with the names of their targets: "Studenti", the chapters' marks and
// what is said before a removal all take them from here.
import {
  getListGroupsQueryOptions,
  useListCourseAccessGrants,
  useListGroups,
  type CourseAccessGrant,
} from '@mish/api-client/courses';
import { useFurtherPages } from '@mish/api-client/further-pages';
import { useTranslation } from '@mish/i18n';
import { useViewer } from './common/viewer';

/** Pages of 100 groups read at most for their names (#724). */
const GROUP_PAGES = 10;

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** `names`: of the students added on this page, for a grant the server has not named yet (`userName`). */
export function useCourseGrants(courseId: string | undefined, names: ReadonlyMap<string, string> = NO_NAMES) {
  const { t } = useTranslation('courses');
  const { isAdmin } = useViewer();
  const grants = useListCourseAccessGrants(courseId ?? '', { query: { enabled: courseId !== undefined } });
  // How many members her groups have; a grant itself names its group and, for another's, the owner (CRS-019).
  const needsGroups = !!grants.data?.some((g) => g.target.type === 'group');
  const groups = useListGroups({ size: 100 }, { query: { enabled: needsGroups } });
  const { elements: knownGroups } = useFurtherPages(
    groups.data,
    (page) => getListGroupsQueryOptions({ page, size: 100 }),
    { maxPages: GROUP_PAGES, enabled: needsGroups },
  );
  const groupOf = (grant: CourseAccessGrant) => knownGroups.find((g) => g.id === grant.target.groupId);

  /** Another teacher's group: the server names its owner only then (`groupOwnerName`, null when not known). */
  const isForeignGroup = (grant: CourseAccessGrant) =>
    grant.target.type === 'group' && !isAdmin && grant.groupOwnerName !== undefined;

  const targetLabel = (grant: CourseAccessGrant) => {
    const { target, groupName, groupOwnerName } = grant;
    if (target.type === 'all-authenticated') return t('access.target.all');
    if (target.type === 'group') {
      if (!groupName) return t('access.target.groupGone');
      if (groupOwnerName === undefined) return t('access.target.group', { name: groupName });
      return groupOwnerName
        ? t('access.target.groupOwned', { name: groupName, owner: groupOwnerName })
        : t('access.target.groupOwnerUnknown', { name: groupName });
    }
    const name = grant.userName || names.get(target.userId ?? '');
    return name
      ? t('access.target.user', { name })
      : t('access.target.userUnknown', { tail: (target.userId ?? '').slice(-6) });
  };

  /** The target with the number of a group's members, where the list of groups knows it. */
  const targetWithCount = (grant: CourseAccessGrant) => {
    const count = grant.target.type === 'group' ? groupOf(grant)?.memberCount : undefined;
    return count === undefined ? targetLabel(grant) : t('access.target.members', { target: targetLabel(grant), count });
  };

  /** The targets of `of` for a question. Deleted groups are counted: they would read as one. */
  const targetList = (of: readonly CourseAccessGrant[]) => {
    const gone = new Set<string | undefined>();
    const labels = new Set<string>();
    for (const grant of of) {
      if (grant.target.type === 'group' && !grant.groupName) gone.add(grant.target.groupId);
      else labels.add(targetWithCount(grant));
    }
    if (gone.size === 1) labels.add(t('access.target.groupGone'));
    else if (gone.size > 1) labels.add(t('access.target.groupsGone', { count: gone.size }));
    return [...labels].join(', ');
  };

  /**
   * The grants while they match the course: not on their way again (nor waiting for the connection to be), not failed.
   * What they reach is said from these.
   */
  const fresh = grants.fetchStatus !== 'idle' || grants.isError ? undefined : grants.data;

  return { grants, fresh, targetList, targetLabel, isForeignGroup };
}
