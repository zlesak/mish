// What the lists of the API share in their Mongo queries.

/** The two names are ordered by their folded keys (SRC-008). */
const FOLDED: Readonly<Record<string, string>> = {
  name: 'nameKey',
  creatorName: 'creatorNameKey',
  userName: 'userNameKey',
};

/** Sort of a list: the requested field, the id as the tie-breaker. */
export function listSort(query: { sortBy: string; sortDir: 'asc' | 'desc' }): Record<string, 1 | -1> {
  const dir = query.sortDir === 'asc' ? 1 : -1;
  return { [FOLDED[query.sortBy] ?? query.sortBy]: dir, _id: dir };
}

/** The filter of a date-time field between two inclusive ends, either may be missing; `undefined` = no filter. */
export function dateRange(from?: string, to?: string): { $gte?: Date; $lte?: Date } | undefined {
  if (from === undefined && to === undefined) return undefined;
  return {
    ...(from === undefined ? {} : { $gte: new Date(from) }),
    ...(to === undefined ? {} : { $lte: new Date(to) }),
  };
}
