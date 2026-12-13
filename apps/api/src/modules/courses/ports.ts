// Ports of the `courses` module: interfaces it owns and another module implements, so the dependencies stay one-way
// (AR-03, AR-06). `chapters` imports `courses` (group membership for chapter access), so `courses` cannot import
// `chapters`; it reads chapters through this port, which `chapters` provides app-wide (CourseChaptersModule).
import type { Principal } from '@mish/service-kit';

export interface CourseChapterFacts {
  readonly id: string;
  readonly name: string;
  readonly state: 'draft' | 'published';
  readonly ownerId: string | null;
}

/**
 * Chapters as courses need them (ADR 0009 R85, R86): which chapters of a course a caller may read (CRS-006, CRS-025,
 * CRS-030), and the name, state and owner of a course's chapters for the course page (`Course.chapters`, Q13 no).
 */
export abstract class CourseChapterDirectory {
  /**
   * The ids among `ids` that `principal` may read now, by the one access definition of `listChapters` (matrix
   * `chapter.read-*`, D7, CRS-002, CRS-016). `groupIdsOf` gives the caller's groups now; it is called at most once and
   * only when the answer can depend on them.
   */
  abstract readableChapterIds(
    principal: Principal,
    ids: readonly string[],
    groupIdsOf: () => Promise<readonly string[]>,
  ): Promise<ReadonlySet<string>>;
  /** Name, state and owner of the existing chapters among `ids` (any state, no authorization). */
  abstract chapterFacts(ids: readonly string[]): Promise<ReadonlyMap<string, CourseChapterFacts>>;
}
