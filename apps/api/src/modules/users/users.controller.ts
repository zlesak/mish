import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import {
  CurrentPrincipal,
  KIT_AUDIT,
  Operation,
  ProblemException,
  subjectSchema,
  type AuditLog,
  type Principal,
} from '@mish/service-kit';
import {
  listQuerySchema,
  peopleQuerySchema,
  studentQuerySchema,
  toPersonSummary,
  toStudentSummary,
  toView,
  type KnownUserView,
  type PersonSummaryView,
  type StudentSummaryView,
} from './user';
import { UsersService } from './users.service';

/** docs/api/users.yaml. */
@Controller('users')
export class UsersController {
  constructor(
    private readonly users: UsersService,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
  ) {}

  /** listUsers (user.read-teachers, admin only): known teachers for choosing a new owner (#113, R32). */
  @Get()
  @Operation('listUsers')
  async list(
    @Query() raw: Record<string, unknown>,
  ): Promise<{ total: number; page: number; elements: KnownUserView[] }> {
    const parsed = listQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? ''), code: i.code.toUpperCase() })),
      });
    }
    const page = await this.users.list(parsed.data);
    return { total: page.total, page: page.page, elements: page.elements.map(toView) };
  }

  /**
   * searchPeople (user.read-people, admin only; #1061): a person by part of the name or login, with roles. Searching alone is not audited, as with listUsers and searchStudents.
   */
  @Get('people')
  @Operation('searchPeople')
  async searchPeople(
    @Query() raw: Record<string, unknown>,
  ): Promise<{ total: number; page: number; elements: PersonSummaryView[] }> {
    const parsed = peopleQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? 'q'), code: i.code.toUpperCase() })),
      });
    }
    const page = await this.users.people(parsed.data);
    return { total: page.total, page: page.page, elements: page.elements.map(toPersonSummary) };
  }

  /**
   * getPerson (user.read-people, admin only; #1061): opening somebody else's page is audited (AUD-013), without content.
   */
  @Get('people/:userId')
  @Operation('getPerson')
  async getPerson(@Param('userId') userId: string, @CurrentPrincipal() principal: Principal): Promise<KnownUserView> {
    const person = subjectSchema.safeParse(userId).success ? await this.users.person(userId) : null;
    if (person === null) throw new ProblemException({ code: 'NOT_FOUND' });
    if (person._id !== principal.sub) {
      this.audit.record({
        action: 'user.read-people',
        outcome: 'success',
        entity: { type: 'user', id: person._id },
        permissions: ['user.read-people'],
      });
    }
    return toView(person);
  }

  /**
   * searchStudents (user.read-students, teacher and admin; AUTH-026, R61, S7): students to add to a group, `q` ≥ 3
   * characters after trimming (else 400 naming `q`), ≤ 20 results of id, name and login only.
   */
  @Get('students')
  @Operation('searchStudents')
  async searchStudents(@Query() raw: Record<string, unknown>): Promise<StudentSummaryView[]> {
    const parsed = studentQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? 'q'), code: i.code.toUpperCase() })),
      });
    }
    return (await this.users.searchStudents(parsed.data)).map(toStudentSummary);
  }

  /**
   * searchTeachers (user.search-teachers, teacher and admin; Po v1 CRS-024, R86, S7): teachers to add as course
   * co-owners, the same narrow shape and bounds as searchStudents (id, name and login only, ≤ 20, no total).
   */
  @Get('teachers')
  @Operation('searchTeachers')
  async searchTeachers(@Query() raw: Record<string, unknown>): Promise<StudentSummaryView[]> {
    const parsed = studentQuerySchema.safeParse(raw);
    if (!parsed.success) {
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ parameter: String(i.path[0] ?? 'q'), code: i.code.toUpperCase() })),
      });
    }
    return (await this.users.searchTeachers(parsed.data)).map(toStudentSummary);
  }
}
