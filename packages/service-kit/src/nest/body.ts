import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { json } from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { Observable } from 'rxjs';
import { currentContext } from '../logging/context';
import { ProblemException, toProblem } from '../result/problem';

/**
 * Stands in for the body when the JSON could not be parsed. The parser runs before the guard, so it must not answer
 * by itself: a malformed body from an anonymous caller is 401 and from a non-owner 403 (AUTH-021, checkOrder). The
 * `ZodBody` pipe, which runs after the guard, turns it into 400 REQUEST_INVALID.
 */
export const MALFORMED_BODY: Readonly<Record<string, never>> = Object.freeze({});

/**
 * JSON body parser registered before Nest's own (which then finds the stream consumed and skips). Parse errors are
 * deferred as above; a body over the limit or with an unsupported encoding is refused right away (413/415/400), before
 * authentication, because reading it further is the cost an attacker wants us to pay.
 */
export function deferredJsonParser(limit = '100kb') {
  const parse = json({ limit });
  return (req: Request, res: Response, next: NextFunction): void => {
    parse(req, res, (error?: unknown) => {
      if (error === undefined) return next();
      const e = error as { type?: string; status?: number };
      if (e.type === 'entity.parse.failed') {
        req.body = MALFORMED_BODY;
        return next();
      }
      const status = typeof e.status === 'number' && e.status >= 400 && e.status < 500 ? e.status : 400;
      const generic = TITLES[status] === undefined ? {} : { type: 'about:blank', title: TITLES[status] };
      const problem = { ...toProblem({ code: 'REQUEST_INVALID' }, currentContext()?.traceId), ...generic, status };
      res.status(status).type('application/problem+json').json(problem);
    });
  };
}

/** Statuses the parser answers itself, with titles that match them (not "Bad request"). */
const TITLES: Readonly<Record<number, string>> = {
  413: 'Payload too large',
  415: 'Unsupported media type',
};

export const malformedBody = (): ProblemException =>
  new ProblemException({ code: 'REQUEST_INVALID', errors: [{ pointer: '', code: 'MALFORMED_JSON' }] });

/**
 * Global backstop for the deferred parse error: interceptors run after the guards (401/403 first, AUTH-021) and before
 * the pipes, so a malformed body is refused with 400 even on a route that takes the body without ZodBody (R2-1).
 */
@Injectable()
export class MalformedBodyInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() === 'http' && context.switchToHttp().getRequest<Request>().body === MALFORMED_BODY) {
      throw malformedBody();
    }
    return next.handle();
  }
}
