/** A group as the grants of a managed chapter or course name it (CRS-019): name and owner, nothing else. */
export interface GrantedGroup {
  readonly name: string;
  readonly ownerId: string;
}

/** `groupName`: null once the group is gone. `groupOwnerName`: only on another's group, null where unknown. */
export interface GrantGroupFields {
  readonly groupName: string | null;
  readonly groupOwnerName?: string | null;
}

/** The ids of the other users whose names `grantGroupFields` needs, so that they are read with the rest at once. */
export function otherGroupOwners(groups: ReadonlyMap<string, GrantedGroup>, viewer: string): string[] {
  return [...groups.values()].flatMap((g) => (g.ownerId === viewer ? [] : [g.ownerId]));
}

export function grantGroupFields(
  group: GrantedGroup | undefined,
  names: ReadonlyMap<string, string>,
  viewer: string,
): GrantGroupFields {
  if (group === undefined) return { groupName: null };
  return {
    groupName: group.name,
    ...(group.ownerId === viewer ? {} : { groupOwnerName: names.get(group.ownerId) ?? null }),
  };
}
