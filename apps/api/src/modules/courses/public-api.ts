import { Injectable } from '@nestjs/common';
import type { Principal } from '@mish/service-kit';
import { visibleTo } from './access';
import { GroupsService } from './groups.service';

/**
 * Public API of `courses` for other modules (AR-03, ADR 0007 R60). `chapters` reads group membership for the access
 * condition `access-grant` (CRS-016: on every request, no cache across requests, S6) and checks the group of a new
 * chapter access grant. No authorization of its own beyond `grantableGroup` (the caller authorized its operation).
 */
export abstract class CoursesPublicApi {
  /** Ids of the groups `sub` is a member of now (index on memberIds). A deleted group has no members (CRS-020). */
  abstract groupIdsOf(sub: string): Promise<readonly string[]>;
  /**
   * The group a chapter may be granted to by `principal` (createChapterAccessGrant): it exists and the caller owns it,
   * or the caller is an admin (CRS-019). null otherwise, so a foreign group looks like a missing one.
   */
  abstract grantableGroup(principal: Principal, groupId: string): Promise<{ id: string; name: string } | null>;
  /**
   * id → name of the groups among `ids` that exist and `principal` may see (own groups; an admin all), for
   * listChapterAccessGrants `groupName` (CRS-019, DEVCR-V11-1 N6): another teacher's group is left out like a missing
   * one, so its name never reaches a teacher through a chapter's grant list.
   */
  abstract groupNames(principal: Principal, ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
}

@Injectable()
export class CoursesPublicApiImpl extends CoursesPublicApi {
  constructor(private readonly groups: GroupsService) {
    super();
  }

  groupIdsOf(sub: string): Promise<readonly string[]> {
    return this.groups.groupIdsOf(sub);
  }

  async grantableGroup(principal: Principal, groupId: string): Promise<{ id: string; name: string } | null> {
    const doc = await this.groups.get(groupId);
    return doc === null || !visibleTo(doc, principal) ? null : { id: doc._id, name: doc.name };
  }

  groupNames(principal: Principal, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    return this.groups.names(ids, principal.roles.has('admin') ? undefined : principal.sub);
  }
}
