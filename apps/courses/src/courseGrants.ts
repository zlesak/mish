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

/** `names`: of the students added on this page (a course grant carries no name of its user). */
export function useCourseGrants(courseId: string | undefined, names: ReadonlyMap<string, string> = NO_NAMES) {
  const { t } = useTranslation('courses');
  const { isAdmin } = useViewer();
  const grants = useListCourseAccessGrants(courseId ?? '', { query: { enabled: courseId !== undefined } });
  // Group names (a course grant carries only the group's id): the groups the caller may see.
  const needsGroups = !!grants.data?.some((g) => g.target.type === 'group');
  const groups = useListGroups({ size: 100 }, { query: { enabled: needsGroups } });
  const { elements: knownGroups, read: groupsRead } = useFurtherPages(
    groups.data,
    (page) => getListGroupsQueryOptions({ page, size: 100 }),
    { maxPages: GROUP_PAGES, enabled: needsGroups },
  );
  const groupOf = (grant: CourseAccessGrant) => knownGroups.find((g) => g.id === grant.target.groupId);
  const allRead = !!groups.data && knownGroups.length >= groups.data.total;

  /** Another teacher's group: a teacher is listed her own ones only (CRS-019). Never claimed of a partly read list. */
  const isForeignGroup = (grant: CourseAccessGrant) =>
    grant.target.type === 'group' && !isAdmin && allRead && !groupOf(grant);

  const targetLabel = (grant: CourseAccessGrant) => {
    const { target } = grant;
    if (target.type === 'all-authenticated') return t('access.target.all');
    if (target.type === 'group') {
      const group = groupOf(grant);
      if (!group?.name) return isForeignGroup(grant) ? t('access.target.groupHidden') : t('access.target.groupUnnamed');
      // The owner's name comes to an admin only (CRS-043).
      return group.ownerName
        ? t('access.target.groupOwned', { name: group.name, owner: group.ownerName })
        : t('access.target.group', { name: group.name });
    }
    const name = names.get(target.userId ?? '');
    return name
      ? t('access.target.user', { name })
      : t('access.target.userUnknown', { tail: (target.userId ?? '').slice(-6) });
  };

  /** The target with the number of a group's members, where the list of groups knows it. */
  const targetWithCount = (grant: CourseAccessGrant) => {
    const count = grant.target.type === 'group' ? groupOf(grant)?.memberCount : undefined;
    return count === undefined ? targetLabel(grant) : t('access.target.members', { target: targetLabel(grant), count });
  };

  /** The targets of `of` for a question. Groups without a name are counted: they would read as one. */
  const targetList = (of: readonly CourseAccessGrant[]) => {
    const unnamed = new Map<string, Set<string | undefined>>();
    const labels = new Set<string>();
    for (const grant of of) {
      if (grant.target.type === 'group' && !groupOf(grant)?.name) {
        const label = targetLabel(grant);
        unnamed.set(label, (unnamed.get(label) ?? new Set()).add(grant.target.groupId));
      } else labels.add(targetWithCount(grant));
    }
    for (const [label, ids] of unnamed) {
      if (ids.size === 1) labels.add(label);
      else if (label === t('access.target.groupHidden'))
        labels.add(t('access.target.groupsHidden', { count: ids.size }));
      else labels.add(t('access.target.groupsUnnamed', { count: ids.size }));
    }
    return [...labels].join(', ');
  };

  /**
   * The grants while they match the course: not on their way again (nor waiting for the connection to be), not failed.
   * What they reach is said from these.
   */
  const fresh = grants.fetchStatus !== 'idle' || grants.isError ? undefined : grants.data;

  return { grants, fresh, targetList, knownGroups, groupsRead, targetLabel, isForeignGroup };
}
