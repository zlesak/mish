import { Inject, Injectable, type NestMiddleware } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { currentContext, KIT_LOGGER, toProblem, type Logger } from '@mish/service-kit';
import { RUM_MAX_EVENTS, RUM_OPTIONS, type RumOptions } from './options';

function eventCount(body: unknown): number {
  const events = (body as { events?: unknown } | null | undefined)?.events;
  return Array.isArray(events) ? Math.min(Math.max(events.length, 1), RUM_MAX_EVENTS) : 1;
}

/**
 * Global safety cap on POST /api/rum (T-B1-06): at most `maxEventsPerWindow` events – log lines – per window for the
 * whole process (DEVCR-V4 F6: counting batches allowed 20× more lines). A batch that does not fit into the rest of the
 * budget is refused whole with 429 before it is validated or logged. The body is already parsed here (≤ 8 kB); the
 * count is taken from `events` capped at the schema maximum, so a malformed body counts as one. Per-IP limiting is
 * nginx's `limit_req zone=rum` (W11); this cap only keeps a flood that gets past it from filling the logs, and it can
 * starve honest clients for the rest of the window – accepted, RUM is orientational. One warning per window.
 */
@Injectable()
export class RumRateLimit implements NestMiddleware {
  private windowStart = 0;
  private count = 0;
  private warned = false;

  constructor(
    @Inject(RUM_OPTIONS) private readonly options: Required<RumOptions>,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {}

  use(req: Request, res: Response, next: NextFunction): void {
    const now = this.options.now();
    if (now - this.windowStart >= this.options.windowMs) {
      this.windowStart = now;
      this.count = 0;
      this.warned = false;
    }
    const events = eventCount(req.body);
    if (this.count + events <= this.options.maxEventsPerWindow) {
      this.count += events;
      next();
      return;
    }
    if (!this.warned) {
      this.warned = true;
      this.logger.warn(
        {
          'event.dataset': 'mish.rum',
          'event.action': 'rate-limited',
          'mish.rum.limit': this.options.maxEventsPerWindow,
        },
        'rum rate cap reached, dropping batches until the window ends',
      );
    }
    const retryAfter = Math.max(1, Math.ceil((this.windowStart + this.options.windowMs - now) / 1000));
    const problem = {
      ...toProblem({ code: 'REQUEST_INVALID' }, currentContext()?.traceId),
      type: 'about:blank',
      title: 'Too many requests',
      status: 429,
    };
    res.status(429).setHeader('Retry-After', String(retryAfter));
    res.type('application/problem+json').json(problem);
  }
}
