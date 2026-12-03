import { Body, Controller, Inject, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import {
  CurrentPrincipal,
  currentContext,
  KIT_LOGGER,
  type Logger,
  Operation,
  ProblemException,
  toProblem,
  type Principal,
} from '@mish/service-kit';
import { RequireFlag } from '../../flags';
import { LearningIngestService } from './ingest.service';
import { eventCount, LEARNING_LIMITS, LearningRateLimit, type LearningLimits } from './rate-limit';
import { LEARNING_MAX_EVENTS, learningBatchSchema } from './schema';

/**
 * POST /api/learning-events (docs/api/analytics.yaml `ingestLearningEvents`, AN-040…AN-046, ADR 0008 R78). With a
 * token, never public (learning events are personal, unlike RUM). Order of the checks as in the contract: body ≤ 8 kB
 * (413, configure-app, before anything) → token and matrix (401, the kit's guard) → flag `analytics.collect` (404) →
 * limits (429 with Retry-After) → strict schema (400) → per event in the service. The limit is checked here, before the
 * schema, so a flood of invalid batches is throttled too; that is also why the body is validated in the handler and not
 * by a pipe (pipes run first). The response is written here (`@Res`): the problem filter cannot answer 429 with the
 * contract's REQUEST_INVALID code.
 */
@Controller('learning-events')
export class LearningIngestController {
  constructor(
    private readonly ingest: LearningIngestService,
    @Inject(LearningRateLimit) private readonly limit: LearningRateLimit,
    @Inject(LEARNING_LIMITS) private readonly limits: LearningLimits,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
  ) {}

  @Post()
  @Operation('ingestLearningEvents')
  @RequireFlag('analytics.collect')
  async post(@Body() body: unknown, @CurrentPrincipal() principal: Principal, @Res() res: Response): Promise<void> {
    const retryAfter = this.limit.take(principal.sub, eventCount(body, LEARNING_MAX_EVENTS));
    if (retryAfter !== null) {
      // One warning per window for operations (as RUM does): the limits only, never who hit them (S9).
      if (this.limit.claimWarning())
        this.logger.warn(
          {
            'event.dataset': 'mish.analytics',
            'event.action': 'learning-rate-limited',
            'mish.analytics.limit.perUser': this.limits.perUser,
            'mish.analytics.limit.perProcess': this.limits.perProcess,
          },
          'learning ingest limit reached, refusing batches until the window ends',
        );
      const problem = {
        ...toProblem({ code: 'REQUEST_INVALID' }, currentContext()?.traceId),
        type: 'about:blank',
        title: 'Too many requests',
        status: 429,
      };
      res.status(429).setHeader('Retry-After', String(retryAfter));
      res.type('application/problem+json').json(problem);
      return;
    }
    const parsed = learningBatchSchema.safeParse(body);
    if (!parsed.success) {
      // The paths only (no values: the body may carry anything, S9).
      throw new ProblemException({
        code: 'REQUEST_INVALID',
        errors: parsed.error.issues.map((i) => ({ pointer: `/${i.path.join('/')}`, code: i.code.toUpperCase() })),
      });
    }
    await this.ingest.ingest(principal, parsed.data);
    res.status(202).end();
  }
}
