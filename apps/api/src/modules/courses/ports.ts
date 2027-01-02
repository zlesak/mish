// Ports of the `courses` module: interfaces it owns and another module implements, so the dependencies stay one-way
// (AR-03, AR-06). `chapters` imports `courses` (group membership for chapter access), so `courses` cannot import
// `chapters`; it reads chapters through this port, which `chapters` provides app-wide (CourseChaptersModule).
import type { Principal } from '@mish/service-kit';
import type { LossGrant } from '../../shared/access-loss';

export interface CourseChapterFacts {
  readonly id: string;
  readonly name: string;
  readonly state: 'draft' | 'published';
  readonly ownerId: string | null;
  /** ADR 0010 R99: the teachers with a right to the chapter (`share` or `edit`); a course grant of theirs reaches it. */
  readonly collaboratorIds: readonly string[];
  /** The chapter's access grants; only when asked for. */
  readonly grants?: readonly CourseChapterGrant[];
}

/** One grant of a chapter as courses need it (CRS-045, CRS-048): `courseId` of an inherited one, else null. */
export interface CourseChapterGrant extends LossGrant {
  readonly courseId: string | null;
}

/**
 * Chapters as courses need them (ADR 0009 R85, R86): which chapters of a course a caller may read (CRS-006, CRS-025,
 * CRS-030), and the name, state, owner and collaborators of a course's chapters (`Course.chapters`, the reach of a
 * course grant and CHAPTER_NOT_SHARED, ADR 0010 R100, R101).
 */
export abstract class CourseChapterDirectory {
  /**
   * The ids among `ids` that `principal` may read now, as getChapter (`readableChapterFilter`: matrix
   * `chapter.read-*`, D7, CRS-002, CRS-016). `groupIdsOf` gives the caller's groups now; it is called at most once and
   * only when the answer can depend on them.
   */
  abstract readableChapterIds(
    principal: Principal,
    ids: readonly string[],
    groupIdsOf: () => Promise<readonly string[]>,
  ): Promise<ReadonlySet<string>>;
  /**
   * The published chapters with an active grant to the group that `principal` may read now (CRS-047), by name, at most
   * `limit`. `groupIdsOf` as in `readableChapterIds`.
   */
  abstract openedToGroup(
    principal: Principal,
    groupId: string,
    groupIdsOf: () => Promise<readonly string[]>,
    limit: number,
  ): Promise<readonly { readonly id: string; readonly name: string }[]>;
  /**
   * Name, state, owner and collaborators of the existing chapters among `ids` (any state, no authorization), and with
   * `withGrants` their access grants.
   */
  abstract chapterFacts(ids: readonly string[], withGrants?: boolean): Promise<ReadonlyMap<string, CourseChapterFacts>>;
}
