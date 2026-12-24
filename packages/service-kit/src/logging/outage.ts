import { isDatabaseUnavailable } from '../resilience/database-errors';
import type { Logger } from './logger';

/**
 * What a loop that polls the database logs when it fails (#737): an outage is one line when it begins, a short one now
 * and then and one when it ends, without stacks. Every other error is logged each time, with its stack.
 */
export class OutageLog {
  private since: number | undefined;
  private saidAt = 0;

  constructor(
    private readonly logger: Logger,
    private readonly dataset: string,
    private readonly everyMs = 60_000,
  ) {}

  failed(error: unknown, message: string): void {
    if (!isDatabaseUnavailable(error)) {
      this.logger.warn({ 'event.dataset': this.dataset, err: error }, message);
      return;
    }
    const now = Date.now();
    if (this.since === undefined) {
      this.since = now;
      this.say(
        'database-outage-start',
        { 'error.message': (error as Error).message },
        `${message}: database unavailable`,
      );
    } else if (now - this.saidAt >= this.everyMs) {
      this.say(
        'database-outage',
        { 'mish.outage.seconds': this.seconds(now) },
        `${message}: database still unavailable`,
      );
    }
  }

  succeeded(): void {
    if (this.since === undefined) return;
    this.logger.info(
      {
        'event.dataset': this.dataset,
        'event.action': 'database-outage-end',
        'mish.outage.seconds': this.seconds(Date.now()),
      },
      'database reachable again',
    );
    this.since = undefined;
  }

  private seconds(now: number): number {
    return Math.round((now - this.since!) / 1000);
  }

  private say(action: string, fields: Record<string, unknown>, message: string): void {
    this.saidAt = Date.now();
    this.logger.warn({ 'event.dataset': this.dataset, 'event.action': action, ...fields }, message);
  }
}
