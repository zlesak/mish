// Ports of the `chapters` module: DI tokens (abstract classes) that other modules implement, so `chapters` depends on
// an interface it owns and never imports those modules' internals (AR-03, AR-06).
import type { Principal } from '@mish/service-kit';
import type { LossCount, LossTarget } from '../../shared/access-loss';
import type { GrantedGroup } from '../../shared/grant-group';

// ---------------------------------------------------------------------------------------------------- users (R32)

/**
 * changeChapterOwner (#113, ADR 0005 R32): the new owner must be a known user with the teacher role; a user grant shows
 * the user's name (#234). ChaptersModule provides it from the `users` module (UsersPublicApi).
 */
export abstract class OwnerDirectory {
  abstract isTeacher(sub: string): Promise<boolean>;
  /**
   * id → display name of known users among `ids` (UsersPublicApi.displayNames): the `userName` of a user grant (CRS-022,
   * #234). Only the name, nothing else about the user; unknown or erased ids are left out.
   */
  abstract displayNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  /**
   * id → display name and login of known users among `ids` (UsersPublicApi.profiles): the list of a chapter's
   * collaborators (CRS-034, ADR 0010 R103), like TeacherSummary. Unknown or erased ids are left out.
   */
  abstract profiles(ids: readonly string[]): Promise<ReadonlyMap<string, { name: string; login: string | null }>>;
}

// ---------------------------------------------------------------------------------------------------- search (R26)

/**
 * Content search for `listChapters?searchText` (ADR 0005 R26, SRC-005, SRC-007). The `search` module implements it in
 * its global SearchIndexModule: `search` needs `chapters` (filterReadable, reindex from primary data), so `chapters`
 * owns this port instead of importing `search`, and both the TS and the Nest imports go one way (search → chapters).
 */
export abstract class ChapterTextSearch {
  /**
   * Ids of chapters (any state, no authorization) whose indexed text contains every word of `q` (SRC-001/002/008); a
   * blank `q` matches nothing (SRC-003). The caller filters them by its own access rules.
   */
  abstract matchChapterIds(q: string): Promise<readonly string[]>;
}

// ---------------------------------------------------------------------------------------------- courses (R60, R61)

/**
 * Groups for chapter access (ADR 0007 R60, CRS-016, CRS-019). ChaptersModule provides it from the `courses` module
 * (CoursesPublicApi), so `chapters` owns the interface it reads and the dependency goes one way (chapters → courses);
 * `courses` tells `chapters` about deleted groups by the event `GroupDeleted` (group-deleted.consumer.ts).
 */
export abstract class GroupDirectory {
  /** The groups `sub` is a member of now; read on every request, never cached across requests (S6). */
  abstract groupIdsOf(sub: string): Promise<readonly string[]>;
  /** The group exists and the caller owns it, or is an admin (createChapterAccessGrant); null = GROUP_NOT_FOUND. */
  abstract grantableGroup(principal: Principal, groupId: string): Promise<{ id: string; name: string } | null>;
  /** id → name and owner of the groups among `ids` that exist, for the grants of a chapter the caller manages. */
  abstract grantedGroups(ids: readonly string[]): Promise<ReadonlyMap<string, GrantedGroup>>;
  /** Those of `ids` the caller owns (an admin: all that exist), for comparing readers (CH-070, CRS-019). */
  abstract visibleGroupIds(principal: Principal, ids: readonly string[]): Promise<ReadonlySet<string>>;
  /** How many students the targets of a change are, each once (CRS-049). */
  abstract countLosing(targets: readonly LossTarget[]): Promise<LossCount>;
  /** id → name of the courses among `ids` (CRS-049; only for a teacher or an admin). */
  abstract courseNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}
