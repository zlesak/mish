/** What the switch of the file tree knows about the tree it replaces. */
export interface TreeSwitchFacts {
  /** Files of the replaced tree that the new one does not name. */
  readonly oldIds: readonly string[];
  /** Files an older tree of the switched model names (MOD-020). */
  readonly olderIds: ReadonlySet<string>;
  readonly usedByQuiz: boolean;
  /** Whether an attempt or result names one of `releasableFiles`; null = there is nobody to ask. */
  readonly namedBySnapshot: boolean | null;
}

export interface TreeSwitch {
  /** The whole replaced tree joins `previousTrees`. */
  readonly retain: boolean;
  /** Uploads that stay `retained` for the model. */
  readonly retained: readonly string[];
  /** Uploads given up: `released`, then deleted. */
  readonly released: readonly string[];
}

/** Old files no older tree holds: the only ones a switch may give up. */
export const releasableFiles = (oldIds: readonly string[], olderIds: ReadonlySet<string>): string[] =>
  oldIds.filter((id) => !olderIds.has(id));

/**
 * MOD-008, MOD-020, MOD-026 (R64, R89): the replaced tree is kept while a quiz uses the model, or an attempt or result
 * names a file the switch would release; with nobody to ask it is kept too (fail closed). Otherwise its files are
 * released, except those an older tree names.
 */
export function decideTreeSwitch({ oldIds, olderIds, usedByQuiz, namedBySnapshot }: TreeSwitchFacts): TreeSwitch {
  const releasable = releasableFiles(oldIds, olderIds);
  const retain = oldIds.length > 0 && (usedByQuiz || (releasable.length > 0 && namedBySnapshot !== false));
  return retain
    ? { retain, retained: oldIds, released: [] }
    : { retain, retained: oldIds.filter((id) => olderIds.has(id)), released: releasable };
}
