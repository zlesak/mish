import pino, { type DestinationStream, type Logger } from 'pino';
import { currentContext } from './context';

export const ECS_VERSION = '8.11.0';

export type { Logger } from 'pino';

export interface LoggerOptions {
  readonly level: string;
  readonly serviceName: string;
  /**
   * Where the JSON lines go; stdout by default (the container's log collector picks them up), written synchronously so
   * the last lines before a crash or a refused start are not lost.
   */
  readonly destination?: DestinationStream;
}

/**
 * One JSON object per line in Elastic Common Schema (ECS logging spec: `@timestamp`, `log.level`, `message`,
 * `ecs.version`), dotted keys like the old system (mishappfrontend docs/logging.md) so the same Loki/Elasticsearch
 * queries keep working. Every line inside a request carries `trace.id` and `user.id` (AUD-007) from the request context.
 * Nothing here logs request or response bodies or headers.
 */
export function createLogger(options: LoggerOptions): Logger {
  return pino(
    {
      level: options.level,
      messageKey: 'message',
      errorKey: 'error',
      base: { 'ecs.version': ECS_VERSION, 'service.name': options.serviceName },
      timestamp: () => `,"@timestamp":"${new Date().toISOString()}"`,
      formatters: {
        level: (label) => ({ 'log.level': label }),
      },
      serializers: { error: ecsError, err: ecsError },
      mixin: () => {
        const ctx = currentContext();
        if (ctx === undefined) return {};
        return ctx.userId === undefined
          ? { 'trace.id': ctx.traceId }
          : { 'trace.id': ctx.traceId, 'user.id': ctx.userId };
      },
    },
    options.destination ?? pino.destination({ dest: 1, sync: true }),
  );
}

/** ECS error fields: error.type, error.message, error.stack_trace. */
function ecsError(value: unknown): Record<string, string> {
  if (value instanceof Error) {
    return { type: value.name, message: value.message, stack_trace: value.stack ?? '' };
  }
  return { message: String(value) };
}
