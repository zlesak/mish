import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Put } from '@nestjs/common';
import {
  CurrentPrincipal,
  KIT_MATRIX,
  LoadedResource,
  Operation,
  ProblemException,
  unwrap,
  ZodBody,
  type PermissionMatrix,
  type Principal,
  type ResourceFacts,
} from '@mish/service-kit';
import { permissionCheck, type AccessCheck } from './access';
import { collaboratorIdSchema, collaboratorInputSchema, type ChapterDocument, type CollaboratorInput } from './chapter';
import { ChapterLoader } from './chapter.loader';
import type { ChapterCollaboratorView, CollaboratorImpactView } from './chapter-collaborators';
import { ChaptersService } from './chapters.service';

/** The permission of the collaborator writes, decided again in the write's transaction (T-B9-10). */
export function collaboratorCheck(matrix: PermissionMatrix, principal: Principal): AccessCheck {
  return permissionCheck(matrix, 'chapter.manage-collaborators', principal);
}

const chapterOf = (resource: ResourceFacts) => resource.entity as ChapterDocument;

/** The `userId` path parameter: 400 REQUEST_INVALID naming it (after authorization, like the body). */
function userIdOf(raw: string): string {
  const parsed = collaboratorIdSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'userId', code: 'PATTERN' }] });
}

/**
 * The collaborators of a chapter (ADR 0010 R99, R103, #393; docs/api/chapter.yaml). Every route is the matrix action
 * `chapter.manage-collaborators` on the chapter's loader: the owner and the admin (a collaborator and another teacher
 * 403, a student 403 ROLE_REQUIRED, a missing chapter 404). The list is also `chapter.read-collaborators`: a co-author
 * (`edit`) reads it, never writes it (O6, #394). The service decides the rest (CRS-034, CRS-037, AUD-012).
 */
@Controller('chapters/:chapterId/collaborators')
export class ChapterCollaboratorsController {
  constructor(
    private readonly chapters: ChaptersService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  private check(principal: Principal): AccessCheck {
    return collaboratorCheck(this.matrix, principal);
  }

  @Get()
  @Operation('listChapterCollaborators', { load: ChapterLoader })
  async list(@LoadedResource() resource: ResourceFacts): Promise<{ elements: ChapterCollaboratorView[] }> {
    return { elements: await this.chapters.listCollaborators(chapterOf(resource)) };
  }

  /** CRS-049: asked before the removal, by those who may remove. */
  @Get(':userId/impact')
  @Operation('getChapterCollaboratorImpact', { load: ChapterLoader })
  impact(
    @LoadedResource() resource: ResourceFacts,
    @Param('userId') rawUserId: string,
  ): Promise<CollaboratorImpactView> {
    return this.chapters.collaboratorImpact(chapterOf(resource), userIdOf(rawUserId));
  }

  @Put(':userId')
  @Operation('putChapterCollaborator', { load: ChapterLoader })
  async put(
    @LoadedResource() resource: ResourceFacts,
    @Param('userId') rawUserId: string,
    @Body(new ZodBody(collaboratorInputSchema)) body: CollaboratorInput,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ elements: ChapterCollaboratorView[] }> {
    const after = unwrap(
      await this.chapters.putCollaborator(chapterOf(resource), userIdOf(rawUserId), body.right, this.check(principal)),
    );
    return { elements: await this.chapters.listCollaborators(after) };
  }

  @Delete(':userId')
  @HttpCode(204)
  @Operation('deleteChapterCollaborator', { load: ChapterLoader })
  async delete(
    @LoadedResource() resource: ResourceFacts,
    @Param('userId') rawUserId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<void> {
    unwrap(await this.chapters.deleteCollaborator(chapterOf(resource), userIdOf(rawUserId), this.check(principal)));
  }
}
