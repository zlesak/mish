import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { json } from 'express';
import type { NextFunction, Request, Response } from 'express';
import type { Observable } from 'rxjs';
import { currentContext } from '../logging/context';
import { ProblemException, toProblem, type AppError } from '../result/problem';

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
export function deferredJsonParser(limit = DEFAULT_BODY_LIMIT, tooLarge?: AppError) {
  const parse = json({ limit });
  return (req: Request, res: Response, next: NextFunction): void => {
    // A gated path decided not to read this body (gatedJsonParser): never read it here either.
    if (req.body === UNREAD_BODY) return next();
    parse(req, res, (error?: unknown) => {
      if (error === undefined) return next();
      const e = error as { type?: string; status?: number };
      if (e.type === 'entity.parse.failed') {
        req.body = MALFORMED_BODY;
        return next();
      }
      const status = typeof e.status === 'number' && e.status >= 400 && e.status < 500 ? e.status : 400;
      // The path's own problem for a body over its limit (e.g. CHAPTER_TOO_LARGE, #234): what the caller should fix.
      if (status === 413 && tooLarge !== undefined) {
        res.status(413).type('application/problem+json').json(toProblem(tooLarge, currentContext()?.traceId));
        return;
      }
      const generic = TITLES[status] === undefined ? {} : { type: 'about:blank', title: TITLES[status] };
      const problem = { ...toProblem({ code: 'REQUEST_INVALID' }, currentContext()?.traceId), ...generic, status };
      res.status(status).type('application/problem+json').json(problem);
    });
  };
}

/** The default JSON body limit of every route (express `bytes` units). */
export const DEFAULT_BODY_LIMIT = '100kb';
const DEFAULT_BODY_LIMIT_BYTES = 100 * 1024;

/**
 * Stands in for a body that was deliberately left unread: a gated path (below) did not admit the caller and the body
 * is larger than the default limit, or of unknown length. The guard refuses such a caller first (401/403, checkOrder);
 * a route that lets one through anyway answers 413 (MalformedBodyInterceptor), never with half a body.
 */
export const UNREAD_BODY: Readonly<Record<string, never>> = Object.freeze({});

const hasBody = (req: Request): boolean =>
  req.headers['transfer-encoding'] !== undefined ||
  (req.headers['content-length'] !== undefined && req.headers['content-length'] !== '0');

/**
 * A larger JSON limit only for callers `admit` lets in (T-B7-04, DEVCR-M2-5 MAJOR-1): the body is read and parsed only
 * after the caller is known to be allowed to send it, so an anonymous or unprivileged client cannot make the app buffer
 * and `JSON.parse` megabytes before authentication. Everyone else falls through: a body within the default limit goes
 * to the default parser (so the guard still answers 401/403 and malformed JSON stays deferred), a larger or chunked one
 * is drained without buffering or parsing (UNREAD_BODY). `admit` failing counts as not admitted. In production nginx
 * caps what can arrive at the location's limit and refuses chapter requests without a token before reading them.
 */
export function gatedJsonParser(limit: string, admit: (req: Request) => Promise<boolean>, tooLarge?: AppError) {
  const parse = deferredJsonParser(limit, tooLarge);
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!hasBody(req)) return next();
    const admitted = await admit(req).catch(() => false);
    if (admitted) return parse(req, res, next);
    const declared = Number(req.headers['content-length']);
    if (
      req.headers['transfer-encoding'] === undefined &&
      Number.isFinite(declared) &&
      declared <= DEFAULT_BODY_LIMIT_BYTES
    ) {
      return next();
    }
    // Not read into memory and never parsed: the bytes are discarded as they arrive, and the request goes on once the
    // stream has ended, so no parser after this one (Nest's own included) finds an unfinished stream to read.
    req.body = UNREAD_BODY;
    req.on('end', () => next());
    req.on('error', () => next());
    req.resume();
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
    if (context.getType() === 'http') {
      const body = context.switchToHttp().getRequest<Request>().body;
      if (body === MALFORMED_BODY) throw malformedBody();
      if (body === UNREAD_BODY) throw new ProblemException({ code: 'FILE_TOO_LARGE' });
    }
    return next.handle();
  }
}
