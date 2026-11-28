import {
  applyDecorators,
  Inject,
  Injectable,
  SetMetadata,
  UseGuards,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { FlagName } from '@mish/flags';
import type { ServerFlags } from '@mish/flags/server';
import { ProblemException } from '@mish/service-kit';
import { FEATURE_FLAGS, REQUIRED_FLAG } from './tokens';

/**
 * Backend side of a flag (D4, PR-02): a route behind a switched-off flag answers 404 NOT_FOUND, the same body as an
 * unknown route. It runs after the kit's guard (authentication, role gate, matrix), so only a public route (such as
 * POST /api/rum) is indistinguishable from a missing one; an authenticated route with its flag off still answers
 * 401/403 first and so reveals that it exists (DEVCR-V4 F9). The order is kept on purpose: the kit's checkOrder
 * starts with authentication.
 */
@Injectable()
export class FlagGuard implements CanActivate {
  constructor(
    @Inject(FEATURE_FLAGS) private readonly flags: ServerFlags,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const name = this.reflector.getAllAndOverride<FlagName | undefined>(REQUIRED_FLAG, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (name === undefined) return true;
    if (await this.flags.isEnabled(name)) return true;
    throw new ProblemException({ code: 'NOT_FOUND' });
  }
}

/** The route exists only while the flag is on. */
export const RequireFlag = (name: FlagName) => applyDecorators(SetMetadata(REQUIRED_FLAG, name), UseGuards(FlagGuard));
