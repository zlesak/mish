import { Controller, Get, Query } from '@nestjs/common';
import { Operation, ProblemException } from '@mish/service-kit';
import { listQuerySchema, toView, type KnownUserView } from './user';
import { UsersService } from './users.service';

/** docs/api/users.yaml. */
@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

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
}
