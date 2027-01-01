import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  CurrentPrincipal,
  KIT_LOGGER,
  ListFilter,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type Logger,
  type PendingFilter,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import {
  groupInputSchema,
  groupJoinSchema,
  groupLocation,
  groupMembersSchema,
  groupUpdateSchema,
  joinCodeInputSchema,
  listQuerySchema,
  memberIdSchema,
  ownerChangeSchema,
  type GroupDocument,
  type GroupInput,
  type GroupMembersInput,
  type GroupUpdate,
  type GroupView,
  type JoinCodeInput,
  type JoinCodeState,
  type OwnerChange,
} from './group';
import { CoursesService, type GroupOpening } from './courses.service';
import { GroupLoader } from './group.loader';
import { GroupsService } from './groups.service';

/** Query parameters: 400 REQUEST_INVALID naming the parameter (shape after authorization, like the body). */
function parseQuery<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new ProblemException({
    code: 'REQUEST_INVALID',
    errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
  });
}

const groupOf = (resource: ResourceFacts) => resource.entity as GroupDocument;

/**
 * docs/api/course.yaml, groups only (ADR 0007 R60: courses and enrollments stay `x-mish-status: planned`, no route).
 * Every route is a matrix operation; the loader feeds group-owner and hides foreign groups from teachers (CRS-019).
 */
@Controller('groups')
export class GroupsController {
  constructor(
    private readonly groups: GroupsService,
    private readonly courses: CoursesService,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {}

  @Get()
  @Operation('listGroups', { filter: true })
  list(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ total: number; page: number; elements: GroupView[] }> {
    return this.groups.list(parseQuery(listQuerySchema, raw), filter, principal);
  }

  @Post()
  @Operation('createGroup', { idempotency: 'optional', audit: { action: 'create', entity: 'group' } })
  async create(
    @Body(new ZodBody(groupInputSchema)) body: GroupInput,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<GroupView> {
    const group = unwrap(await this.groups.create(body, principal));
    res.setHeader('Location', groupLocation(group.id));
    return group;
  }

  /** CRS-046; a static path before `:groupId`, as `join`. */
  @Get('memberships')
  @Operation('listMyGroups')
  async memberships(
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ elements: { id: string; name: string; ownerName: string | null }[] }> {
    return { elements: await this.groups.memberships(principal.sub) };
  }

  /** Static path before `:groupId` (Express matches in order; `join` is not an id the loader would accept anyway). */
  @Post('join')
  @HttpCode(200)
  @Operation('joinGroup', { audit: { action: 'join', entity: 'group' } })
  async join(
    @Body(new ZodBody(groupJoinSchema)) body: { code: string },
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ groupId: string; name: string } & GroupOpening> {
    const joined = unwrap(await this.groups.join(principal, body.code));
    return { ...joined, ...(await this.opening(principal, joined.groupId)) };
  }

  /** The join is done by now: a failed read of what it opened is logged and answered as not read, never as an error. */
  private async opening(principal: Principal, groupId: string): Promise<GroupOpening> {
    try {
      return await this.courses.groupOpening(principal, groupId);
    } catch (error) {
      this.logger.error(
        { 'event.dataset': 'mish.courses', 'event.action': 'group-opening-failed', error },
        'joined a group, but what it opened could not be read',
      );
      return { ownerName: null, chapters: null, courses: null };
    }
  }

  @Get(':groupId')
  @Operation('getGroup', { load: GroupLoader })
  get(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal): Promise<GroupView> {
    return this.groups.detail(groupOf(resource), principal);
  }

  @Put(':groupId')
  @Operation('updateGroup', { load: GroupLoader, audit: { action: 'update', entity: 'group' } })
  async update(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(groupUpdateSchema)) body: GroupUpdate,
    @CurrentPrincipal() principal: Principal,
  ): Promise<GroupView> {
    return unwrap(await this.groups.update(groupOf(resource), body, principal));
  }

  @Put(':groupId/owner')
  @Operation('changeGroupOwner', { load: GroupLoader, audit: { action: 'owner-changed', entity: 'group' } })
  async changeOwner(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(ownerChangeSchema)) body: OwnerChange,
    @CurrentPrincipal() principal: Principal,
  ): Promise<GroupView> {
    return unwrap(await this.groups.changeOwner(groupOf(resource), body, principal));
  }

  @Delete(':groupId')
  @HttpCode(204)
  @Operation('deleteGroup', { load: GroupLoader, audit: { action: 'delete', entity: 'group' } })
  async delete(@LoadedResource() resource: ResourceFacts): Promise<void> {
    unwrap(await this.groups.delete(groupOf(resource)));
  }

  @Post(':groupId/members')
  @HttpCode(200)
  @Operation('addGroupMembers', { load: GroupLoader, audit: { action: 'members-added', entity: 'group' } })
  async addMembers(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(groupMembersSchema)) body: GroupMembersInput,
    @CurrentPrincipal() principal: Principal,
  ): Promise<GroupView> {
    return unwrap(await this.groups.addMembers(groupOf(resource), body.userIds, principal));
  }

  @Delete(':groupId/members/:userId')
  @HttpCode(204)
  @Operation('removeGroupMember', { load: GroupLoader, audit: { action: 'member-removed', entity: 'group' } })
  async removeMember(@LoadedResource() resource: ResourceFacts, @Param('userId') userId: string): Promise<void> {
    const id = memberIdSchema.safeParse(userId);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'userId', code: 'PATTERN' }] });
    }
    unwrap(await this.groups.removeMember(groupOf(resource), id.data));
  }

  @Post(':groupId/join-code')
  @Operation('createGroupJoinCode', { load: GroupLoader, audit: { action: 'join-code-created', entity: 'group' } })
  async createCode(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(joinCodeInputSchema)) body: JoinCodeInput,
  ): Promise<JoinCodeState & { code: string }> {
    return unwrap(await this.groups.createCode(groupOf(resource), body));
  }

  @Delete(':groupId/join-code')
  @HttpCode(204)
  @Operation('deleteGroupJoinCode', { load: GroupLoader, audit: { action: 'join-code-deleted', entity: 'group' } })
  async deleteCode(@LoadedResource() resource: ResourceFacts): Promise<void> {
    unwrap(await this.groups.deleteCode(groupOf(resource)));
  }
}
