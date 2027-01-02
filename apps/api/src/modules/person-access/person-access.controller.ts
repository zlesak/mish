import { Controller, Get, Inject, Param } from '@nestjs/common';
import {
  CurrentPrincipal,
  KIT_AUDIT,
  Operation,
  ProblemException,
  subjectSchema,
  type AuditLog,
  type Principal,
} from '@mish/service-kit';
import { PersonAccessService, type PersonAccessView } from './person-access.service';

/** docs/api/users.yaml. */
@Controller('users')
export class PersonAccessController {
  constructor(
    private readonly access: PersonAccessService,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
  ) {}

  /**
   * getPersonAccess (user.read-person-access, admin only; #1061): the whole view in one answer, so one opening is one
   * audit record (AUD-014), without content.
   */
  @Get('people/:userId/access')
  @Operation('getPersonAccess')
  async get(@Param('userId') userId: string, @CurrentPrincipal() principal: Principal): Promise<PersonAccessView> {
    const view = subjectSchema.safeParse(userId).success ? await this.access.of(userId) : null;
    if (view === null) throw new ProblemException({ code: 'NOT_FOUND' });
    // Nothing is listed for a teacher or an administrator, and one's own access is no one else's data.
    if (!view.byRole && userId !== principal.sub) {
      this.audit.record({
        action: 'user.read-person-access',
        outcome: 'success',
        entity: { type: 'user', id: userId },
        permissions: ['user.read-person-access'],
      });
    }
    return view;
  }
}
