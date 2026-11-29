// Ports of the `chapters` module: DI tokens (abstract classes) that other modules implement, so `chapters` depends on
// an interface it owns and never imports those modules' internals (AR-03, AR-06).

// ---------------------------------------------------------------------------------------------------- users (R32)

/**
 * changeChapterOwner (#113, ADR 0005 R32): the new owner must be a known user with the teacher role. ChaptersModule
 * provides it from the `users` module (UsersPublicApi.isTeacher).
 */
export abstract class OwnerDirectory {
  abstract isTeacher(sub: string): Promise<boolean>;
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
