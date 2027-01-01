import { describe, expect, it } from 'vitest';
import { parseFlagConfig, type FlagName } from '../src/index.js';
import { createServerFlags } from '../src/server.js';

function capture() {
  const warnings: { fields: Record<string, unknown>; message: string }[] = [];
  return {
    warnings,
    logger: { warn: (fields: Record<string, unknown>, message: string) => warnings.push({ fields, message }) },
  };
}

describe('server flags (OpenFeature server SDK, provider from configuration)', () => {
  it('a flag switched off in the configuration evaluates to false; on to true', async () => {
    const off = await createServerFlags(parseFlagConfig('{"rum":false}'), capture().logger, 'test-off');
    expect(await off.isEnabled('rum')).toBe(false);
    const on = await createServerFlags(parseFlagConfig('{"rum":true}'), capture().logger, 'test-on');
    expect(await on.isEnabled('rum')).toBe(true);
  });

  it('an unknown flag evaluates to the given default and logs a warning naming it', async () => {
    const log = capture();
    const flags = await createServerFlags(parseFlagConfig(undefined), log.logger, 'test-unknown');
    expect(await flags.isEnabled('no-such-flag' as FlagName)).toBe(false);
    expect(log.warnings).toEqual([
      {
        fields: expect.objectContaining({
          'event.dataset': 'mish.flags',
          'mish.flag': 'no-such-flag',
          'error.code': 'FLAG_NOT_FOUND',
        }),
        message: 'unknown feature flag, using the default',
      },
    ]);
  });

  it('webValues are the configured values of web flags only', async () => {
    const flags = await createServerFlags(parseFlagConfig('{"rum":false}'), capture().logger, 'test-web');
    expect(flags.webValues()).toEqual({
      rum: false,
      'chapters.moodle-import': true,
      'analytics.client': false,
      'analytics.reading-time': true,
    });
  });
});
