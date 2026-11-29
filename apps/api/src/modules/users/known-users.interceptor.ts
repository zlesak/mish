import { Inject, Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { from, switchMap, type Observable } from 'rxjs';
import { currentContext, KIT_LOGGER, type Logger } from '@mish/service-kit';
import { seenUserFrom } from './user';
import { UsersService } from './users.service';

/**
 * R32: every authenticated request records its caller as a known user (at most once per 15 minutes, UsersService).
 * Interceptors run after the guard, and only when it let the request through. The caller is the principal the guard
 * verified in this request: the guard puts its `sub` into the request context (`currentContext().userId`) and nothing
 * else does, so a public route or an anonymous request has none and writes nothing. The name and roles come from the
 * same Authorization header the guard verified (seenUserFrom). A failed write is logged and never fails the request.
 */
@Injectable()
export class KnownUsersInterceptor implements NestInterceptor {
  constructor(
    private readonly users: UsersService,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const sub = currentContext()?.userId;
    if (sub === undefined) return next.handle();
    const request = context.switchToHttp().getRequest<Request>();
    const user = seenUserFrom(sub, request.headers.authorization);
    if (user === null) return next.handle();
    return from(
      this.users.record(user).catch((e: unknown) => {
        this.logger.warn({ 'event.dataset': 'mish.users', err: e }, 'known user not recorded');
      }),
    ).pipe(switchMap(() => next.handle()));
  }
}
