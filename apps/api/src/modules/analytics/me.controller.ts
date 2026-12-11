import { Controller, Get } from '@nestjs/common';
import { CurrentPrincipal, ListFilter, Operation, type PendingFilter, type Principal } from '@mish/service-kit';
import type { LearningSummary } from './me';
import { MyLearning } from './me.service';

/** The only condition of the matrix cell `analytics.read-own` (every role): the data are the caller's own. */
const SELF = 'self';

/**
 * docs/api/analytics.yaml, "Moje studium" (AN-6, ADR 0008 R76, R77). The route takes no id of a user and no query: the
 * pseudonym comes from the token (AN-030). `self` is a filter here, as for `listMyAttempts`: the service always reads the
 * caller's own records whatever the filter says, and the controller fails closed if the matrix ever grants this operation
 * under another condition (or none), because the code would then not follow the matrix.
 */
@Controller('analytics/me')
export class AnalyticsMeController {
  constructor(private readonly learning: MyLearning) {}

  @Get('summary')
  @Operation('getMyLearningSummary', { filter: true })
  summary(@ListFilter() filter: PendingFilter, @CurrentPrincipal() principal: Principal): Promise<LearningSummary> {
    if (filter.unrestricted || filter.anyOf.some(({ when }) => when.length !== 1 || when[0] !== SELF)) {
      throw new Error(`getMyLearningSummary applies only the condition ${SELF}`);
    }
    return this.learning.summary(principal);
  }
}
