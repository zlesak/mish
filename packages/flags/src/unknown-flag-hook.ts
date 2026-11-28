import { ErrorCode, type BaseHook, type FlagValue } from '@openfeature/core';

/** What the hook needs from a logger: pino (service-kit) and the browser console adapter both fit. */
export interface FlagLogger {
  warn(fields: Record<string, unknown>, message: string): void;
}

/**
 * Logs every evaluation of a flag the provider does not know (a typo or a removed flag): OpenFeature then returns the
 * caller's default, which is safe but silent. Other errors (provider not ready) are logged by the provider itself.
 */
export function unknownFlagHook(logger: FlagLogger): BaseHook<FlagValue, Record<string, unknown>, void, void> {
  return {
    finally(context, details) {
      if (details.errorCode !== ErrorCode.FLAG_NOT_FOUND) return;
      logger.warn(
        { 'event.dataset': 'mish.flags', 'mish.flag': context.flagKey, 'error.code': details.errorCode },
        'unknown feature flag, using the default',
      );
    },
  };
}
