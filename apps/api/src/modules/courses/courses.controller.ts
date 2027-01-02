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
import {
  CurrentPrincipal,
  decide,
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
import {
  courseGrantLocation,
  courseInputSchema,
  courseListQuerySchema,
  courseLocation,
  courseUpdateSchema,
  idSchema,
  impactChapterSchema,
  type CourseGrantView,
  type CourseImpactView,
  type CourseInput,
  type CourseUpdate,
  type CourseView,
} from './course';
import { courseFacts, coursePermissionCheck } from './access';
import { CourseLoader, type LoadedCourse } from './course.loader';
import { CoursesService, type OwnersShown } from './courses.service';
import { accessGrantInputSchema, type AccessGrantInput } from '../../shared/grant-input';
import { OwnerNamesInterceptor } from '../users';

const loaded = (resource: ResourceFacts) => resource.entity as LoadedCourse;

/**
 * docs/api/course.yaml, courses (ADR 0009 R85, R86; PV-3). Enrollments stay `x-mish-status: planned` (R85, no route).
 * Every route is a matrix operation; the loader feeds published, course-visible and course-owner.
 */
@UseInterceptors(OwnerNamesInterceptor)
@Controller('courses')
export class CoursesController {
  constructor(
    private readonly courses: CoursesService,
    @Inject(KIT_MATRIX) private readonly matrix: PermissionMatrix,
  ) {}

  @Get()
  @Operation('listCourses', { filter: true })
  list(
    @Query() raw: Record<string, unknown>,
    @ListFilter() filter: PendingFilter,
    @CurrentPrincipal() principal: Principal,
  ): Promise<{ total: number; page: number; elements: CourseView[] }> {
    const parsed = courseListQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
      });
    }
    return this.courses.list(parsed.data, filter, principal);
  }

  @Post()
  @Operation('createCourse', { idempotency: 'optional', audit: { action: 'course.create', entity: 'course' } })
  async create(
    @Body(new ZodBody(courseInputSchema)) body: CourseInput,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CourseView> {
    const course = unwrap(await this.courses.create(body, principal, this.ownersShown(principal)));
    res.setHeader('Location', courseLocation(course.id));
    return course;
  }

  @Get(':courseId')
  @Operation('getCourse', { load: CourseLoader })
  get(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal): Promise<CourseView> {
    const { course, readable } = loaded(resource);
    return this.courses.detail(course, principal, readable, this.mayManageOwners(principal, resource));
  }

  /**
   * The guard decides the edit itself (`course.edit-own` / `course.edit-others`); a change of `ownerIds` additionally
   * needs `course.manage-owners` (Q15, CRS-024), decided here on the same facts, so the matrix stays the only rule.
   */
  @Put(':courseId')
  @Operation('updateCourse', {
    load: CourseLoader,
    actions: ['course.edit-own', 'course.edit-others'],
    audit: { action: 'course.update', entity: 'course' },
  })
  async update(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(courseUpdateSchema)) body: CourseUpdate,
    @CurrentPrincipal() principal: Principal,
  ): Promise<CourseView> {
    const mayManageOwners = this.mayManageOwners(principal, resource);
    return unwrap(
      await this.courses.update(loaded(resource).course, body, principal, mayManageOwners, this.ownersShown(principal)),
    );
  }

  @Delete(':courseId')
  @HttpCode(204)
  @Operation('deleteCourse', { load: CourseLoader, audit: { action: 'course.delete', entity: 'course' } })
  async delete(@LoadedResource() resource: ResourceFacts, @CurrentPrincipal() principal: Principal): Promise<void> {
    const check = coursePermissionCheck(this.matrix, 'course.delete', principal);
    unwrap(await this.courses.delete(loaded(resource).course, check));
  }

  /**
   * CRS-048: asked before deleting the course or removing a chapter, so by those who may do that (`course.edit-*`,
   * the same callers as `course.delete`).
   */
  @Get(':courseId/impact')
  @Operation('getCourseImpact', { load: CourseLoader, actions: ['course.edit-own', 'course.edit-others'] })
  async impact(
    @LoadedResource() resource: ResourceFacts,
    @Query('chapterId') rawChapterId: unknown,
  ): Promise<CourseImpactView> {
    const chapterId = impactChapterSchema.safeParse(rawChapterId);
    if (!chapterId.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'chapterId', code: 'PATTERN' }] });
    }
    return unwrap(await this.courses.impact(loaded(resource).course, chapterId.data));
  }

  @Get(':courseId/access-grants')
  @Operation('listCourseAccessGrants', { load: CourseLoader })
  listGrants(
    @LoadedResource() resource: ResourceFacts,
    @CurrentPrincipal() principal: Principal,
  ): Promise<CourseGrantView[]> {
    return this.courses.listGrants(loaded(resource).course, principal);
  }

  @Post(':courseId/access-grants')
  @Operation('createCourseAccessGrant', {
    load: CourseLoader,
    idempotency: 'optional',
    audit: { action: 'course.grant', entity: 'course' },
  })
  async createGrant(
    @LoadedResource() resource: ResourceFacts,
    @Body(new ZodBody(accessGrantInputSchema)) body: AccessGrantInput,
    @CurrentPrincipal() principal: Principal,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CourseGrantView> {
    const check = coursePermissionCheck(this.matrix, 'course.grant-access', principal);
    const grant = unwrap(await this.courses.createGrant(loaded(resource).course, body, principal, check));
    res.setHeader('Location', courseGrantLocation(grant.courseId, grant.id));
    return grant;
  }

  @Delete(':courseId/access-grants/:grantId')
  @HttpCode(204)
  @Operation('deleteCourseAccessGrant', { load: CourseLoader, audit: { action: 'course.revoke', entity: 'course' } })
  async deleteGrant(
    @LoadedResource() resource: ResourceFacts,
    @Param('grantId') grantId: string,
    @CurrentPrincipal() principal: Principal,
  ): Promise<void> {
    const id = idSchema.safeParse(grantId);
    if (!id.success) {
      throw new ProblemException({ code: 'REQUEST_INVALID', errors: [{ parameter: 'grantId', code: 'PATTERN' }] });
    }
    const check = coursePermissionCheck(this.matrix, 'course.grant-access', principal);
    unwrap(await this.courses.deleteGrant(loaded(resource).course, id.data, check));
  }

  /** `course.manage-owners` on the loaded course (Q15, CRS-024): the owner and the admin. */
  private mayManageOwners(principal: Principal, resource: ResourceFacts): boolean {
    return decide(this.matrix, ['course.manage-owners'], principal, resource).ok;
  }

  /**
   * CRS-033 (#431): a write's answer names the owners when the caller may manage them on the course as written – the
   * same matrix cell on the course after the write (an owner who removed herself no longer gets them).
   */
  private ownersShown(principal: Principal): OwnersShown {
    return (doc) => decide(this.matrix, ['course.manage-owners'], principal, courseFacts(doc, principal, false)).ok;
  }
}
