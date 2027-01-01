import { Inject, Injectable } from '@nestjs/common';
import type { MongoClient } from 'mongodb';
import type { ServerFlags } from '@mish/flags/server';
import {
  JobQueue,
  KIT_AUDIT,
  KIT_LOGGER,
  KIT_MONGO,
  LearningEventPublisher,
  type AuditLog,
  type Logger,
  type Principal,
} from '@mish/service-kit';
import { FEATURE_FLAGS } from '../flags';
import { ROLLUP_JOB, ROLLUP_DEDUPE } from './rollup';
import { myLearningData, setObjection, type LearningData, type LearningPreferences } from './preferences';

/** The audit verb of a changed objection (AUD-010). */
export const OBJECTION_AUDIT_ACTION = 'analytics.objection';

/**
 * Transparency and the objection (AN-8, ADR 0008 R74): the pseudonym is derived here from the caller's own token (the
 * kit's publisher holds the key, AN-001); no operation takes a user id. The objection takes effect at once and on the
 * server: the ingest reads `analytics_preferences` on every batch (AN-050) and every aggregation reads `objectors()` on
 * every request (AN-052). The one stored aggregate, the monthly rollup, is computed again for the months closed before
 * the objection: a raised objection enqueues a rollup run (never run in the request; runRollup recomputes every month
 * whose marker is older than the newest objection).
 */
@Injectable()
export class MyLearningPreferences {
  constructor(
    @Inject(KIT_MONGO) private readonly mongo: MongoClient,
    @Inject(FEATURE_FLAGS) private readonly flags: ServerFlags,
    @Inject(KIT_AUDIT) private readonly audit: AuditLog,
    @Inject(KIT_LOGGER) private readonly logger: Logger,
    private readonly learning: LearningEventPublisher,
    private readonly queue: JobQueue,
  ) {}

  async data(principal: Principal): Promise<LearningData> {
    const [collect, client, readingTime] = await Promise.all([
      this.flags.isEnabled('analytics.collect'),
      this.flags.isEnabled('analytics.client'),
      this.flags.isEnabled('analytics.reading-time'),
    ]);
    return myLearningData(this.mongo.db(), this.learning.learnerKeyOf(principal.sub), { collect, client, readingTime });
  }

  async update(principal: Principal, objection: boolean): Promise<LearningPreferences> {
    const { state, changed } = await setObjection(
      this.mongo.db(),
      this.learning.learnerKeyOf(principal.sub),
      objection,
      new Date(),
    );
    // AUD-010: the user id (from the request context) and the new state; never the pseudonym (no entity id). A repeated
    // request that changed nothing is not a success to audit (AUD-004).
    if (changed)
      this.audit.record({
        action: OBJECTION_AUDIT_ACTION,
        outcome: 'success',
        entity: { type: 'learning-preferences' },
        objection,
      });
    if (changed && objection) {
      // The objection is saved and enforced already; a failed enqueue only delays the recompute to the daily run. Same
      // dedupe key as the daily run: a queued one serves this objection too, and a running one that has not seen it
      // leaves months whose marker is stale, which the next daily run recomputes.
      await this.queue
        .enqueue({ kind: ROLLUP_JOB, payload: {}, dedupeKey: ROLLUP_DEDUPE })
        .catch((e: unknown) =>
          this.logger.warn(
            { 'event.dataset': 'mish.analytics', 'event.action': 'rollup-enqueue-failed', err: e },
            'rollup after an objection not enqueued; the daily run recomputes it',
          ),
        );
    }
    return state;
  }
}
