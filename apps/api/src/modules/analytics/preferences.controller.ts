import { Body, Controller, Get, Injectable, Put } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import {
  CurrentPrincipal,
  ListFilter,
  Operation,
  ZodBody,
  type PendingFilter,
  type Principal,
  type ResourceFacts,
  type ResourceLoader,
} from '@mish/service-kit';
import type { LearningData, LearningPreferences } from './preferences';
import { MyLearningPreferences, OBJECTION_AUDIT_ACTION } from './preferences.service';

/** The only condition of the matrix cells `analytics.read-own` and `analytics.preferences-own`: the caller's own. */
const SELF = 'self';

/** Contract `LearningPreferencesInput`: closed (additionalProperties: false). */
const preferencesInput = z.object({ objection: z.boolean() }).strict();

/**
 * The preferences a PUT changes are always the caller's own: the route takes no user id and the service keys them by
 * the pseudonym of the token. The loader states exactly that (`self` holds), so the matrix cell is decided by the guard
 * like any loaded object; the audit entity has no id (the pseudonym never goes to the audit, AUD-010).
 */
@Injectable()
export class OwnPreferencesLoader implements ResourceLoader {
  async load(_request: Request, principal: Principal): Promise<ResourceFacts> {
    return { userId: principal.sub, audit: { type: 'learning-preferences' } };
  }
}

/**
 * docs/api/analytics.yaml, "Data o mém učení" and the objection (AN-8, ADR 0008 R74; AN-050…AN-052, AUD-010). Neither
 * route takes an id of a user or a query: the pseudonym comes from the token. Not behind `analytics.collect`: a student
 * may see that nothing is collected and may object before anything is.
 */
@Controller('analytics/me')
export class LearningPreferencesController {
  constructor(private readonly preferences: MyLearningPreferences) {}

  @Get('data')
  @Operation('getMyLearningData', { filter: true })
  data(@ListFilter() filter: PendingFilter, @CurrentPrincipal() principal: Principal): Promise<LearningData> {
    // As getMyLearningSummary: `self` is a filter the service always applies; fail closed if the matrix ever grants the
    // operation under another condition (or none), because the code would then not follow the matrix.
    if (filter.unrestricted || filter.anyOf.some(({ when }) => when.length !== 1 || when[0] !== SELF)) {
      throw new Error(`getMyLearningData applies only the condition ${SELF}`);
    }
    return this.preferences.data(principal);
  }

  @Put('preferences')
  @Operation('updateMyLearningPreferences', {
    load: OwnPreferencesLoader,
    audit: { action: OBJECTION_AUDIT_ACTION, entity: 'learning-preferences' },
  })
  update(
    @Body(new ZodBody(preferencesInput)) body: z.infer<typeof preferencesInput>,
    @CurrentPrincipal() principal: Principal,
  ): Promise<LearningPreferences> {
    return this.preferences.update(principal, body.objection);
  }
}

/** Everything of "Data o mém učení" except the controller (AnalyticsMeModule registers both). */
export const LEARNING_PREFERENCES_PROVIDERS = [MyLearningPreferences, OwnPreferencesLoader];
