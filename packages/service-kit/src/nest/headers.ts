import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';

/** The cache policy of an API answer that does not name its own (#367). */
export const DEFAULT_CACHE_CONTROL = 'no-store';

/**
 * Default response headers of every answer, set before anything else can answer (body limits, guards, the problem
 * filter, unknown routes):
 * - `Cache-Control: no-store`: an API answer is personal or changes with the next write, so neither the browser nor a
 *   shared cache may keep it. It is only a default: an operation with a policy of its own (`@Header('Cache-Control', …)`
 *   or `res.setHeader`) replaces it, because both write after this middleware.
 */
export function defaultHeadersMiddleware() {
  return (_req: Request, res: Response, next: NextFunction): void => {
    res.setHeader('Cache-Control', DEFAULT_CACHE_CONTROL);
    next();
  };
}

/** `X-Powered-By: Express` names the framework to anyone who asks; nothing needs it. */
export function disablePoweredBy(app: INestApplication): void {
  const instance: unknown = app.getHttpAdapter().getInstance();
  if (typeof (instance as { disable?: unknown }).disable === 'function') {
    (instance as { disable(setting: string): void }).disable('x-powered-by');
  }
}
