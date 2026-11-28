import type { NextFunction, Request, Response } from 'express';
import { correlationId, requestContext, type RequestContext } from './context';
import type { Logger } from './logger';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/**
 * First middleware of the app: opens the request context (correlation id from/into X-Request-Id, AUD-006) and writes
 * one access line when the response is finished. Only method, path (without the query string, it may carry personal
 * data), status and duration are logged; never headers or bodies (AUD-003, T-B5-09).
 */
export function requestContextMiddleware(logger: Logger) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const ctx: RequestContext = { traceId: correlationId(req.headers['x-request-id']) };
    res.setHeader(REQUEST_ID_HEADER, ctx.traceId);
    const started = process.hrtime.bigint();
    res.on('finish', () => {
      const fields: Record<string, unknown> = {
        'event.dataset': 'mish.http',
        'trace.id': ctx.traceId,
        'http.request.method': req.method,
        // originalUrl: req.path is relative to the router that answered (an unknown route would lose the /api prefix).
        'url.path': req.originalUrl.split('?')[0],
        'http.response.status_code': res.statusCode,
        'event.duration': Number(process.hrtime.bigint() - started),
      };
      if (ctx.userId !== undefined) fields['user.id'] = ctx.userId;
      logger[levelOf(String(fields['url.path']), res.statusCode)](fields, 'request completed');
    });
    requestContext.run(ctx, next);
  };
}

/** 5xx is an error, 503 (not ready) a warning; successful health probes (every few seconds) only at debug. */
function levelOf(path: string, status: number): 'error' | 'warn' | 'info' | 'debug' {
  if (status === 503) return 'warn';
  if (status >= 500) return 'error';
  if (status < 400 && /\/health(\/|$)/.test(path)) return 'debug';
  return 'info';
}
