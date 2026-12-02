import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { z } from 'zod';
import {
  CurrentPrincipal,
  ListFilter,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type PendingFilter,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import {
  accessGrantInputSchema,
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
  type AccessGrantInput,
  type AccessGrantView,
  type ChapterDocument,
  type ChapterInput,
  type ChapterUpdate,
  type ChapterView,
  type QuickChapterView,
  type PublishInput,
} from './chapter';
import { ChapterLoader } from './chapter.loader';
import { ChaptersService, type ChapterPublication } from './chapters.service';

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
@Controller('chapters')
export class ChaptersController {
  constructor(private readonly chapters: ChaptersService) {}

  @Get()
  @Operation('listChapters', { filter: true })
  list(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ total: number; page: number; elements: QuickChapterView[] }> {
    return this.chapters.list(parseQuery(listQuerySchema, raw), filter, principal);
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
    return toQuickView(chapter);
  }

  @Get(':chapterId')
  @Operation('getChapter', { load: ChapterLoader })
  get(@LoadedResource() resource: ResourceFacts): ChapterView {
    return toView(chapterOf(resource));
  }

  @Get(':chapterId/summary')
  @Operation('getChapterSummary', { load: ChapterLoader })
  summary(@LoadedResource() resource: ResourceFacts): QuickChapterView {
    return toQuickView(chapterOf(resource));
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
    @Body(new ZodBody(ownerChangeSchema)) body: { ownerId: string; version: number },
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
    const grant = unwrap(await this.chapters.createGrant(doc, body, principal));
    res.setHeader('Location', grantLocation(doc._id, grant.id));
    return grant;
  }

  @Delete(':chapterId/access-grants/:grantId')
  @HttpCode(204)
  @Operation('deleteChapterAccessGrant', { load: ChapterLoader, audit: { action: 'delete', entity: 'access-grant' } })
  async deleteGrant(@LoadedResource() resource: ResourceFacts, @Param('grantId') grantId: string): Promise<void> {
    const id = idSchema.safeParse(grantId);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'grantId', code: 'PATTERN' }] });
    }
    unwrap(await this.chapters.deleteGrant(chapterOf(resource), id.data));
  }
}
