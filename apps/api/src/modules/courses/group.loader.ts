import { Inject, Injectable } from '@nestjs/common';
import type { Request } from 'express';
import {
  KIT_AUDIT,
  KIT_MATRIX,
  ProblemException,
  type AuditLog,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
  type ResourceLoader,
} from '@mish/service-kit';
import { groupFacts, visibleTo } from './access';
import { idSchema } from './group';
import { GroupsService } from './groups.service';

/**
 * The operations behind GroupLoader, by method and route (the guard's own operation state is not part of the kit's
 * public API): their operationId and the audit verb of their `@Operation` (groups.controller.ts).
 */
const OPERATIONS: Record<string, { operationId: string; action: string }> = {
  'GET /api/groups/:groupId': { operationId: 'getGroup', action: 'getGroup' },
  'PUT /api/groups/:groupId': { operationId: 'updateGroup', action: 'update' },
  'DELETE /api/groups/:groupId': { operationId: 'deleteGroup', action: 'delete' },
  'POST /api/groups/:groupId/members': { operationId: 'addGroupMembers', action: 'members-added' },
  'DELETE /api/groups/:groupId/members/:userId': { operationId: 'removeGroupMember', action: 'member-removed' },
  'POST /api/groups/:groupId/join-code': { operationId: 'createGroupJoinCode', action: 'join-code-created' },
  'DELETE /api/groups/:groupId/join-code': { operationId: 'deleteGroupJoinCode', action: 'join-code-deleted' },
};

/**
 * checkOrder step "load" for /groups/{groupId}/**: the group and the facts the matrix needs (group-owner, group-manual).
 * A group the caller may not know about (another teacher's, CRS-019, Q14 B) is not loaded: 404 NOT_FOUND, the same
 * answer as for a group that does not exist (access.ts `visibleTo`). Because the guard then never reaches its own
 * denial, the loader writes the `denied` audit record itself (AUD-005, DEVCR-V11-7 MAJOR-2): only the group's id,
 * never its name. A group that does not exist is a plain 404 without a record, as everywhere else.
 */
@Injectable()
export class GroupLoader implements ResourceLoader {
  constructor(
    private readonly groups: GroupsService,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  async load(request: Request, principal: Principal): Promise<ResourceFacts | undefined> {
    const id = idSchema.safeParse(request.params['groupId']);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'groupId', code: 'PATTERN' }] });
    }
    const doc = await this.groups.get(id.data);
    if (doc === null) return undefined;
    if (!visibleTo(doc, principal)) {
      const route = (request.route as { path?: string } | undefined)?.path ?? request.path;
      const op = OPERATIONS[`${request.method} ${route}`];
      this.audit.record({
        action: op?.action ?? `${request.method} group`,
        outcome: 'denied',
        userId: principal.sub,
        reason: 'NOT_FOUND: foreign group (CRS-019)',
        permissions: op === undefined ? [] : (this.matrix.operations.get(op.operationId) ?? []),
        entity: { type: 'group', id: doc._id },
      });
      return undefined;
    }
    return groupFacts(doc, principal);
  }
}
