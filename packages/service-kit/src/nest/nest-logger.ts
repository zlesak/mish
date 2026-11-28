import type { LoggerService } from '@nestjs/common';
import type { Logger } from '../logging/logger';

/** Nest's own messages (startup, route mapping, lifecycle) go through the same ECS logger. */
export class NestLogger implements LoggerService {
  constructor(private readonly logger: Logger) {}

  log(message: unknown, context?: string): void {
    this.logger.info(fields(context), String(message));
  }
  error(message: unknown, stack?: string, context?: string): void {
    this.logger.error(
      { ...fields(context), ...(stack === undefined ? {} : { 'error.stack_trace': stack }) },
      String(message),
    );
  }
  warn(message: unknown, context?: string): void {
    this.logger.warn(fields(context), String(message));
  }
  debug(message: unknown, context?: string): void {
    this.logger.debug(fields(context), String(message));
  }
  verbose(message: unknown, context?: string): void {
    this.logger.trace(fields(context), String(message));
  }
}

function fields(context: string | undefined): Record<string, string> {
  return context === undefined ? {} : { 'log.logger': context };
}
