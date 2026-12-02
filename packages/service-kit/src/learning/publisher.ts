import { randomUUID } from 'node:crypto';
import type { ClientSession } from 'mongodb';
import { DomainEventPublisher, type EventEnvelope } from '../events/events';
import { learnerKey } from './learner-key';
import {
  LEARNING_EVENT_TYPE,
  LEARNING_EVENT_VERSION,
  learningStatementSchema,
  type LearningEventData,
} from './statement';

/** What a server-side producer (T1: `chapters`, `assessment`) hands over: the publisher adds `k`, `ts`, `c.src`, `c.rel`. */
export interface LearningRecordInput {
  readonly v: LearningEventData['v'];
  readonly o: LearningEventData['o'];
  readonly r?: LearningEventData['r'];
  readonly c?: Omit<LearningEventData['c'], 'src' | 'rel'>;
  /** When it happened; the server's clock by default (never the client's). */
  readonly ts?: Date;
}

export interface LearningEventPublisherOptions {
  /** ANALYTICS_LEARNER_KEY (config). */
  readonly key: string;
  /** Release the record is attributed to (`c.rel`): RELEASE_COMMIT or the version. */
  readonly release: string;
  /** Whether collection is on: the app binds it to the flag `analytics.collect` (R74, AN-007). */
  readonly enabled: () => boolean | Promise<boolean>;
}

/**
 * The one boundary producers use to emit learning events (ADR 0008 R72): a `LearningEventRecorded` v1 in the outbox, in
 * the producer's transaction (AS-03: the record exists if and only if the change committed). The data carry only the
 * pseudonym `k` derived here from `sub`, never `sub` itself (AN-001), and are validated against the closed schema first
 * (AN-002), so a wrong field throws in the producer's tests rather than reaching the outbox. With collection off it
 * writes nothing at all (AN-007). Later the outbox is swapped for a Kafka adapter (R82) without touching producers.
 */
export class LearningEventPublisher {
  constructor(
    private readonly events: DomainEventPublisher,
    private readonly options: LearningEventPublisherOptions,
  ) {}

  /** The pseudonym of `sub` (the student's own view, the erasure). */
  learnerKeyOf(sub: string): string {
    return learnerKey(sub, this.options.key);
  }

  async isEnabled(): Promise<boolean> {
    return (await this.options.enabled()) === true;
  }

  /** The written envelope, or null when collection is off. */
  async record(
    sub: string,
    input: LearningRecordInput,
    { session }: { readonly session: ClientSession },
  ): Promise<EventEnvelope<LearningEventData> | null> {
    if (!(await this.isEnabled())) return null;
    const k = this.learnerKeyOf(sub);
    const data = learningStatementSchema.parse({
      k,
      v: input.v,
      o: input.o,
      ...(input.r === undefined ? {} : { r: input.r }),
      c: { ...input.c, src: 'server', rel: this.options.release },
      ts: input.ts ?? new Date(),
    });
    return this.events.publish(session, {
      type: LEARNING_EVENT_TYPE,
      version: LEARNING_EVENT_VERSION,
      aggregate: { type: 'learner', id: k },
      data,
      // Never the request's trace id: every log line of the request carries trace.id next to user.id (= sub), so it
      // would pair the pseudonym with the subject without the key (S1, DEVCR-AN-2 M2).
      correlationId: randomUUID(),
    });
  }
}
