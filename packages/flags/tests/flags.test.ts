import { describe, expect, it } from 'vitest';
import { FLAGS, FlagConfigError, parseFlagConfig, webFlagValues } from '../src/index.js';

describe('typed flag list and FEATURE_FLAGS (R22, KD-05)', () => {
  it('every flag has a default, an owner issue and a removal condition (PR-02: a flag is temporary)', () => {
    for (const [name, def] of Object.entries(FLAGS)) {
      // Lower case and dashes, optionally prefixed by the owning module (`models.conversion`, PLAN-M2 D4 flag).
      expect(name).toMatch(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)?$/);
      expect(typeof def.default).toBe('boolean');
      expect(def.issue).toMatch(/^#\d+$/);
      expect(def.removeWhen.length).toBeGreaterThan(10);
    }
  });

  it('no FEATURE_FLAGS = the typed defaults', () => {
    const defaults = {
      rum: true,
      'models.conversion': true,
      'chapters.moodle-import': true,
      'analytics.collect': false,
      'analytics.client': false,
      'analytics.reading-time': true,
    };
    expect(parseFlagConfig(undefined)).toEqual(defaults);
    expect(parseFlagConfig('')).toEqual(defaults);
  });

  it('a value from the configuration overrides the default', () => {
    expect(parseFlagConfig('{"rum":false}')).toEqual({
      rum: false,
      'models.conversion': true,
      'chapters.moodle-import': true,
      'analytics.collect': false,
      'analytics.client': false,
      'analytics.reading-time': true,
    });
    expect(parseFlagConfig('{"models.conversion":false}')).toEqual({
      rum: true,
      'models.conversion': false,
      'chapters.moodle-import': true,
      'analytics.collect': false,
      'analytics.client': false,
      'analytics.reading-time': true,
    });
    expect(parseFlagConfig('{"chapters.moodle-import":false}')).toEqual({
      rum: true,
      'models.conversion': true,
      'chapters.moodle-import': false,
      'analytics.collect': false,
      'analytics.client': false,
      'analytics.reading-time': true,
    });
    expect(parseFlagConfig('{"analytics.collect":true}')['analytics.collect']).toBe(true);
    // ADR 0008 R74: the browser collector is off by default (production until the DPO approves), on by configuration.
    expect(parseFlagConfig('{"analytics.client":true}')['analytics.client']).toBe(true);
    // AN-047: reading time is measured unless the operator switches it off.
    expect(parseFlagConfig('{"analytics.reading-time":false}')['analytics.reading-time']).toBe(false);
  });

  it('AN-007: analytics.collect is off by default (production until the DPO approves) and never sent to the web', () => {
    expect(FLAGS['analytics.collect'].default).toBe(false);
    expect(FLAGS['analytics.collect'].web).toBe(false);
    expect(webFlagValues(parseFlagConfig('{"analytics.collect":true}'))).not.toHaveProperty('analytics.collect');
  });

  it.each([
    ['an unknown flag', '{"rum":true,"rumm":false}', /FEATURE_FLAGS.*rumm/],
    ['a wrong type', '{"rum":"no"}', /FEATURE_FLAGS.*rum/],
    ['not JSON', '{rum:false}', /FEATURE_FLAGS: not valid JSON/],
    ['not an object', '[true]', /FEATURE_FLAGS/],
  ])('refuses %s (the app does not start)', (_, raw, message) => {
    expect(() => parseFlagConfig(raw)).toThrow(FlagConfigError);
    expect(() => parseFlagConfig(raw)).toThrow(message);
  });

  it('the web gets only flags marked web: true', () => {
    expect(
      webFlagValues({
        rum: false,
        'models.conversion': true,
        'chapters.moodle-import': true,
        'analytics.collect': true,
        'analytics.client': true,
        'analytics.reading-time': true,
      }),
    ).toEqual({
      rum: false,
      'chapters.moodle-import': true,
      'analytics.client': true,
      'analytics.reading-time': true,
    });
    expect(Object.keys(webFlagValues(parseFlagConfig(undefined)))).toEqual(
      Object.entries(FLAGS)
        .filter(([, d]) => d.web)
        .map(([n]) => n),
    );
  });
});

describe('web flags in their own module (size of @mish/flags/web)', () => {
  it('WEB_FLAGS are exactly the flags with web: true (the bundle content is pinned in size.test.ts)', async () => {
    const { WEB_FLAGS } = await import('../src/web-flags.js');
    expect(Object.keys(WEB_FLAGS)).toEqual(
      Object.entries(FLAGS)
        .filter(([, d]) => d.web)
        .map(([n]) => n),
    );
  });
});
