// Who loses access when some of the grants on a thing go (CRS-048, CRS-049): the part that needs no database. A `key`
// is one thing that may be lost (a chapter of a course, a course of a chapter); who the members of a group are, and so
// how many students it is, is counted by the `courses` module (GroupsService.countLosing).

export interface LossGrant {
  readonly target: { readonly type: string; readonly userId?: string; readonly groupId?: string };
  readonly validFrom: Date | null;
  readonly validTo: Date | null;
}

export interface LossKey {
  /** The grants the change takes away. */
  readonly lost: readonly LossGrant[];
  /** The grants that stay. */
  readonly kept: readonly LossGrant[];
}

/** One user or group with the keys it loses a grant of and the keys it keeps one of. */
export interface LossTarget {
  readonly userId?: string;
  readonly groupId?: string;
  readonly lost: readonly number[];
  readonly kept: readonly number[];
}

export interface LossPlan {
  readonly targets: readonly LossTarget[];
  /** Keys that a grant "to all signed-in" opened and no such grant keeps open: how many students that is, is not known. */
  readonly everyone: ReadonlySet<number>;
}

const activeAt = (now: Date) => (g: LossGrant) =>
  (g.validFrom === null || g.validFrom.getTime() <= now.getTime()) &&
  (g.validTo === null || g.validTo.getTime() >= now.getTime());

/** Only grants that hold `now` count: what is taken is what a student can open today (CRS-048). */
export function planLoss(keys: readonly LossKey[], now: Date): LossPlan {
  const targets = new Map<string, { userId?: string; groupId?: string; lost: Set<number>; kept: Set<number> }>();
  const everyone = new Set<number>();
  const add = (grant: LossGrant, side: 'lost' | 'kept', key: number) => {
    const { userId, groupId, type } = grant.target;
    const id = type === 'user' ? userId : groupId;
    if (id === undefined) return;
    const entry = targets.get(`${type}:${id}`) ?? {
      ...(type === 'user' ? { userId: id } : { groupId: id }),
      lost: new Set<number>(),
      kept: new Set<number>(),
    };
    entry[side].add(key);
    targets.set(`${type}:${id}`, entry);
  };
  keys.forEach(({ lost, kept }, key) => {
    const staying = kept.filter(activeAt(now));
    const going = lost.filter(activeAt(now));
    if (going.length === 0 || staying.some((g) => g.target.type === 'all-authenticated')) return;
    if (going.some((g) => g.target.type === 'all-authenticated')) {
      everyone.add(key);
      return;
    }
    for (const g of going) add(g, 'lost', key);
    for (const g of staying) add(g, 'kept', key);
  });
  return {
    targets: [...targets.values()].map((t) => ({ ...t, lost: [...t.lost], kept: [...t.kept] })),
    everyone,
  };
}

/** Students per key and altogether (each once). */
export interface LossCount {
  readonly students: number;
  readonly perKey: ReadonlyMap<number, number>;
}
