import { Catch, HttpException, Inject, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { AuditLog } from '../audit/audit';
import { currentContext } from '../logging/context';
import type { Logger } from '../logging/logger';
import { DATABASE_RETRY_AFTER_S, isDatabaseUnavailable } from '../resilience/database-errors';
import {
  isStatusProblem,
  ProblemException,
  statusProblem,
  toProblem,
  type AppError,
  type ProblemCode,
} from '../result/problem';
import { kitState } from './decorators';
import { KIT_AUDIT, KIT_LOGGER } from './tokens';

/**
 * Every error leaves the app as application/problem+json with `code` (KD-02); `instance` is the correlation id the UI
 * shows next to a 500 (#64). Unexpected errors are logged with their stack and answered with a bare INTERNAL_ERROR
 * (no internals in the response); a failed operation that declares an audit verb is audited as failure (AUD-005).
 * A database that cannot be reached or does not answer is 503 with `Retry-After`, here for every route (#723).
 */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  constructor(
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
  ) {}

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();
    // An answer that has begun cannot be turned into a problem (#737): the failure is logged and the response cut off.
    const started = response.headersSent;
    // A problem is never cached, whatever Cache-Control the operation's @Header set before the handler threw.
    if (!started) response.setHeader('Cache-Control', 'no-store');
    // 405/413/415 from the framework or the guard (media type, #368): REQUEST_INVALID with the status, generic title.
    if (exception instanceof HttpException && !(exception instanceof ProblemException)) {
      const status = exception.getStatus();
      if (isStatusProblem(status) && !started) {
        response.status(status).type('application/problem+json').json(statusProblem(status, currentContext()?.traceId));
        return;
      }
    }
    const error = this.toAppError(exception);
    const problem = toProblem(error, currentContext()?.traceId);
    const databaseDown = isDatabaseUnavailable(exception);
    const failure = databaseDown || (problem.status >= 500 && problem.status !== 503);
    if (failure) {
      this.logger.error({ error: exception }, databaseDown ? 'database unavailable' : 'request failed');
      const operation = kitState(request).operation;
      if (operation?.audit !== undefined) {
        const entity = kitState(request).resource?.audit ?? { type: operation.audit.entity };
        this.audit.record({ action: operation.audit.action, outcome: 'failure', entity, reason: problem.code });
      }
    }
    if (started) {
      if (!failure) this.logger.warn({ error: exception }, 'request failed after the answer had started');
      // It must not look complete.
      if (!response.writableEnded) response.destroy();
      return;
    }
    if (error.retryAfterSeconds !== undefined) response.setHeader('Retry-After', String(error.retryAfterSeconds));
    response.status(problem.status).type('application/problem+json').json(problem);
  }

  private toAppError(exception: unknown): AppError {
    if (exception instanceof ProblemException) return exception.appError;
    if (exception instanceof HttpException) {
      // Framework errors: unknown route, malformed JSON, body too large, wrong content type.
      return {
        code:
          CODE_BY_STATUS[exception.getStatus()] ??
          (exception.getStatus() >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_INVALID'),
      };
    }
    if (isDatabaseUnavailable(exception))
      return { code: 'SERVICE_UNAVAILABLE', retryAfterSeconds: DATABASE_RETRY_AFTER_S };
    return { code: 'INTERNAL_ERROR' };
  }
}

const CODE_BY_STATUS: Readonly<Record<number, ProblemCode>> = {
  400: 'REQUEST_INVALID',
  401: 'UNAUTHENTICATED',
  403: 'NOT_PERMITTED',
  404: 'NOT_FOUND',
};
