import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
  UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  CurrentPrincipal,
  KIT_MATRIX,
  ListFilter,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type PendingFilter,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { actionFilter } from '../../shared/action-filter';
import { accessGrantInputSchema, type AccessGrantInput } from '../../shared/grant-input';
import {
  chapterInputSchema,
  chapterLocation,
  chapterUpdateSchema,
  deleteQuerySchema,
  grantLocation,
  idSchema,
  listQuerySchema,
  ownerChangeSchema,
  publishInputSchema,
  toQuickView,
  toView,
  versionInputSchema,
  type AccessGrantView,
  type ChapterDocument,
  type ChapterInput,
  type ChapterUpdate,
  type ChapterView,
  type OwnerChange,
  type QuickChapterView,
  type PublishInput,
} from './chapter';
import { permissionCheck, readableChapterFilter, type AccessCheck } from './access';
import { ChapterLoader } from './chapter.loader';
import { ChapterListing, type Shareable } from './chapter-listing';
import type { ChapterPublication } from './chapter-publishing';
import { ChaptersService } from './chapters.service';
import { OwnerNamesInterceptor } from '../users';

/** Query parameters: 400 REQUEST_INVALID naming the parameter (shape after authorization, like the body). */
function parseQuery<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new ProblemException({
    code: 'REQUEST_INVALID',
    errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
  });
}

const chapterOf = (resource: ResourceFacts) => resource.entity as ChapterDocument;

/** docs/api/chapter.yaml. Every route is a matrix operation; the loader feeds the conditions (owner, published, …). */
@UseInterceptors(OwnerNamesInterceptor)
@Controller('chapters')
export class ChaptersController {
  constructor(
    private readonly chapters: ChaptersService,
    private readonly listing: ChapterListing,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  @Get()
  @Operation('listChapters', { filter: true })
  list(
    @Query() raw: Record<string, unknown>,
    // The kit binds a filter route to its @ListFilter. The guard's filter covers every action of listChapters, so it
    // includes chapter.list-issues; neither list below uses it as is (see `access`).
    @ListFilter() _filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ total: number; page: number; elements: QuickChapterView[] }> {
    const query = parseQuery(listQuerySchema, raw);
    // CH-039 (PV-8): `hasIssues=true` is the list of chapters to repair, decided by chapter.list-issues alone – what a
    // teacher may read through chapter.read-others (Q10 A) never widens it; a student has no cell (an empty page).
    // The plain list is what getChapter would answer (readableChapterFilter): the guard's filter of the operation would
    // also carry chapter.list-issues, whose unconditional admin cell is not a read of chapters (#374).
    const access =
      query.hasIssues === true
        ? actionFilter(this.matrix, 'chapter.list-issues', principal)
        : readableChapterFilter(this.matrix, principal);
    return this.listing.list(query, access, principal, query.shareable === true ? this.shareable(principal) : 'all');
  }

  /**
   * SRC-026 (ADR 0010 R101): what the caller may add to a course, from the matrix of courses – an unrestricted
   * `course.edit-others` (the admin) any chapter; a cell of `course.edit-own` (a teacher) her own and shared ones
   * (CRS-036 decides the same in `courses`); nothing else (a student: an empty page, not 403).
   */
  private shareable(principal: Principal): Shareable {
    if (actionFilter(this.matrix, 'course.edit-others', principal).unrestricted) return 'all';
    return actionFilter(this.matrix, 'course.edit-own', principal).anyOf.length > 0 ? 'mine' : 'none';
  }

  @Post()
  @Operation('createChapter', { idempotency: 'optional', audit: { action: 'create', entity: 'chapter' } })
  async create(
    @Body(new ZodBody(chapterInputSchema)) body: ChapterInput,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<QuickChapterView> {
    const chapter = unwrap(await this.chapters.create(body, principal));
    res.setHeader('Location', chapterLocation(chapter._id));
    // The contract answers createChapter with QuickChapter (no content).
    return toQuickView(chapter, principal);
  }

  // `myRight` (ADR 0010 R99): on the reads of a chapter, for a teacher and an admin; the writes' answers leave it out.
  @Get(':chapterId')
  @Operation('getChapter', { load: ChapterLoader })
  get(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal): ChapterView {
    return toView(chapterOf(resource), principal);
  }

  @Get(':chapterId/summary')
  @Operation('getChapterSummary', { load: ChapterLoader })
  summary(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal): QuickChapterView {
    return toQuickView(chapterOf(resource), principal);
  }

  @Put(':chapterId')
  @Operation('updateChapter', { load: ChapterLoader, audit: { action: 'update', entity: 'chapter' } })
  async update(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(chapterUpdateSchema)) body: ChapterUpdate,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ChapterView> {
    return unwrap(await this.chapters.update(chapterOf(resource), body, principal));
  }

  @Delete(':chapterId')
  @HttpCode(204)
  @Operation('deleteChapter', { load: ChapterLoader, audit: { action: 'delete', entity: 'chapter' } })
  async delete(@LoadedResource() resource: ResourceFacts, @Query() raw: Record<string, unknown>): Promise<void> {
    const { version } = parseQuery(deleteQuerySchema, raw);
    unwrap(await this.chapters.delete(chapterOf(resource), version));
  }

  @Post(':chapterId/publish')
  @HttpCode(200)
  @Operation('publishChapter', { load: ChapterLoader, audit: { action: 'publish', entity: 'chapter' } })
  async publish(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(publishInputSchema)) body: PublishInput,
    @CurrentPrincipal() principal: Principal,
  ): Promise<ChapterPublication> {
    return unwrap(await this.chapters.publish(chapterOf(resource), body.version, principal, body.access));
  }

  @Post(':chapterId/unpublish')
  @HttpCode(200)
  @Operation('unpublishChapter', { load: ChapterLoader, audit: { action: 'unpublish', entity: 'chapter' } })
  async unpublish(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(versionInputSchema)) body: { version: number },
  ): Promise<ChapterView> {
    return unwrap(await this.chapters.unpublish(chapterOf(resource), body.version));
  }

  @Put(':chapterId/owner')
  @Operation('changeChapterOwner', { load: ChapterLoader, audit: { action: 'owner-changed', entity: 'chapter' } })
  async changeOwner(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(ownerChangeSchema)) body: OwnerChange,
  ): Promise<ChapterView> {
    return unwrap(await this.chapters.changeOwner(chapterOf(resource), body));
  }

  // ------------------------------------------------------------------------------------- access grants (#119, API only)

  @Get(':chapterId/access-grants')
  @Operation('listChapterAccessGrants', { load: ChapterLoader })
  listGrants(
    @LoadedResource() resource: ResourceFacts,
    @CurrentPrincipal() principal: Principal,
  ): Promise<AccessGrantView[]> {
    return this.chapters.listGrants(chapterOf(resource), principal);
  }

  @Post(':chapterId/access-grants')
  @Operation('createChapterAccessGrant', {
    load: ChapterLoader,
    idempotency: 'optional',
    audit: { action: 'create', entity: 'access-grant' },
  })
  async createGrant(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(accessGrantInputSchema)) body: AccessGrantInput,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccessGrantView> {
    const doc = chapterOf(resource);
    const grant = unwrap(await this.chapters.createGrant(doc, body, principal, this.grantCheck(principal)));
    res.setHeader('Location', grantLocation(doc._id, grant.id));
    return grant;
  }

  @Delete(':chapterId/access-grants/:grantId')
  @HttpCode(204)
  @Operation('deleteChapterAccessGrant', { load: ChapterLoader, audit: { action: 'delete', entity: 'access-grant' } })
  async deleteGrant(
    @LoadedResource() resource: ResourceFacts,
    @Param('grantId') grantId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<void> {
    const id = idSchema.safeParse(grantId);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'grantId', code: 'PATTERN' }] });
    }
    unwrap(await this.chapters.deleteGrant(chapterOf(resource), id.data, this.grantCheck(principal)));
  }

  private grantCheck(principal: Principal): AccessCheck {
    return permissionCheck(this.matrix, 'access-grant.manage', principal);
  }
}
