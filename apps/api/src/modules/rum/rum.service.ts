import { Inject, Injectable } from '@nestjs/common';
import { KIT_LOGGER, type Logger } from '@mish/service-kit';
import type { Browser } from './browser';
import type { RumBatch } from './rum.schema';

/**
 * Writes a validated batch as ECS lines with `event.dataset: mish.rum` (R23), one per event. Only the route template,
 * remote, release, browser family/version and the metric value or error class and scrubbed text (FE-07); the request
 * context adds trace.id. No database: RUM is a log stream that leaves with the other logs (#96).
 */
@Injectable()
export class RumService {
  constructor(@Inject(KIT_LOGGER) private readonly logger: Logger) {}

  record(batch: RumBatch, browser: Browser): void {
    const common = {
      'event.dataset': 'mish.rum',
      'mish.rum.release': batch.release,
      'mish.rum.route': batch.route,
      ...(batch.remote === undefined ? {} : { 'mish.rum.remote': batch.remote }),
      'user_agent.name': browser.name,
      ...(browser.version === undefined ? {} : { 'user_agent.version': browser.version }),
    };
    for (const event of batch.events) {
      if (event.type === 'vital') {
        this.logger.info(
          {
            ...common,
            'event.kind': 'metric',
            'mish.rum.metric': event.name,
            'mish.rum.value': event.value,
            'mish.rum.rating': event.rating,
          },
          'rum vital',
        );
      } else {
        this.logger.warn(
          {
            ...common,
            'event.kind': 'event',
            'mish.rum.source': event.source,
            'error.type': event.name,
            ...(event.fault === undefined ? {} : { 'mish.rum.fault': event.fault }),
            ...(event.message === undefined || event.message === '' ? {} : { 'error.message': event.message }),
          },
          'rum error',
        );
      }
    }
  }
}
