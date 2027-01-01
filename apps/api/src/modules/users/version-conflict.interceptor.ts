import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { Request } from 'express';
import { catchError, from, mergeMap, throwError, type Observable } from 'rxjs';
import { kitState, ProblemException, type AppError, type Principal } from '@mish/service-kit';
import { UsersService } from './users.service';

/**
 * Says in a 409 VERSION_CONFLICT who wrote the current version: `savedBySelf` when it is the caller (another window),
 * else `savedByName` of a known user, else nothing. Only to who may edit the document as it is now (an owner, a
 * co-author with `edit`, an admin): one who lost that right between the guard's read and the write reads no name.
 */
@Injectable()
export class VersionConflictInterceptor implements NestInterceptor {
  constructor(private readonly users: UsersService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      catchError((error: unknown) => {
        if (!(error instanceof ProblemException) || error.appError.savedBy === undefined)
          return throwError(() => error);
        const { principal } = kitState(context.switchToHttp().getRequest<Request>());
        return from(this.named(error.appError, principal)).pipe(
          mergeMap((named) => throwError(() => new ProblemException(named))),
        );
      }),
    );
  }

  private async named({ savedBy, ...error }: AppError, principal: Principal | undefined): Promise<AppError> {
    if (savedBy === undefined || principal === undefined) return error;
    if (!principal.roles.has('admin') && !savedBy.editors.includes(principal.sub)) return error;
    if (savedBy.id === principal.sub) return { ...error, params: { ...error.params, savedBySelf: true } };
    const name = (await this.users.displayNames([savedBy.id])).get(savedBy.id);
    return name === undefined ? error : { ...error, params: { ...error.params, savedByName: name } };
  }
}
