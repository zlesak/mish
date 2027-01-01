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

/** One user or group with what it loses a grant of and what it keeps one of. */
export interface LossTarget {
  readonly userId?: string;
  readonly groupId?: string;
  readonly lost: readonly number[];
  readonly kept: readonly number[];
}

/** A key is counted as `key * KEY_SPAN + n`, one for each distinct period in which something of it is taken. */
export const KEY_SPAN = 100_000;

export interface LossPlan {
  /** `lost` and `kept` of a target are the numbers of periods (see KEY_SPAN), not of keys. */
  readonly targets: readonly LossTarget[];
  /** Keys that a grant "to all signed-in" opened and no such grant keeps open: how many students that is, is not known. */
  readonly everyone: ReadonlySet<number>;
  /** When everything that is taken is still to come: the earliest day it would start; else null. */
  readonly from: Date | null;
}

/** Whether the grant still gives something: now or later. */
export const notOver = (g: LossGrant, now: Date) => g.validTo === null || g.validTo.getTime() >= now.getTime();

/** Whether `kept` holds for the whole rest of `lost`: from now, or from its later start, to its end. */
export function covers(kept: LossGrant, lost: LossGrant, now: Date): boolean {
  const start = Math.max(now.getTime(), lost.validFrom?.getTime() ?? 0);
  return (
    (kept.validFrom === null || kept.validFrom.getTime() <= start) &&
    (kept.validTo === null || (lost.validTo !== null && kept.validTo.getTime() >= lost.validTo.getTime()))
  );
}

/**
 * What is taken is what a student can open through the lost grants now or later (CRS-048). A kept grant saves it only
 * when it covers the whole of that period by itself; several that only together do are counted as a loss.
 */
export function planLoss(keys: readonly LossKey[], now: Date): LossPlan {
  const targets = new Map<string, { userId?: string; groupId?: string; lost: Set<number>; kept: Set<number> }>();
  const everyone = new Set<number>();
  const starts: number[] = [];
  const add = (grant: LossGrant, side: 'lost' | 'kept', period: number) => {
    const { userId, groupId, type } = grant.target;
    const id = type === 'user' ? userId : groupId;
    if (id === undefined) return;
    const entry = targets.get(`${type}:${id}`) ?? {
      ...(type === 'user' ? { userId: id } : { groupId: id }),
      lost: new Set<number>(),
      kept: new Set<number>(),
    };
    entry[side].add(period);
    targets.set(`${type}:${id}`, entry);
  };
  keys.forEach(({ lost, kept }, key) => {
    const taken = lost.filter(
      (l) => notOver(l, now) && !kept.some((k) => k.target.type === 'all-authenticated' && covers(k, l, now)),
    );
    starts.push(...taken.map((l) => l.validFrom?.getTime() ?? 0));
    if (taken.some((l) => l.target.type === 'all-authenticated')) {
      everyone.add(key);
      return;
    }
    const periods = new Map<string, number>();
    for (const l of taken) {
      const id = `${Math.max(now.getTime(), l.validFrom?.getTime() ?? 0)}:${l.validTo?.getTime() ?? ''}`;
      let period = periods.get(id);
      if (period === undefined) {
        period = key * KEY_SPAN + periods.size;
        periods.set(id, period);
        for (const k of kept) if (covers(k, l, now)) add(k, 'kept', period);
      }
      add(l, 'lost', period);
    }
  });
  const first = Math.min(...starts);
  return {
    targets: [...targets.values()].map((t) => ({ ...t, lost: [...t.lost], kept: [...t.kept] })),
    everyone,
    from: starts.length > 0 && first > now.getTime() ? new Date(first) : null,
  };
}

/** Students per key and altogether (each once). */
export interface LossCount {
  readonly students: number;
  readonly perKey: ReadonlyMap<number, number>;
}

/** `from` as it is answered: a day only where somebody loses something, not when other accesses cover all of it. */
export const lossFrom = (plan: LossPlan, students: number): string | null =>
  students > 0 || plan.everyone.size > 0 ? (plan.from?.toISOString() ?? null) : null;
