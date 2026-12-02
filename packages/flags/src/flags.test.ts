import { describe, expect, it } from 'vitest';
import { FLAGS, FlagConfigError, parseFlagConfig, webFlagValues } from './index.js';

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
    expect(parseFlagConfig(undefined)).toEqual({
      rum: true,
      'models.conversion': true,
      'chapters.moodle-import': true,
      'analytics.client': false,
    });
    expect(parseFlagConfig('')).toEqual({
      rum: true,
      'models.conversion': true,
      'chapters.moodle-import': true,
      'analytics.client': false,
    });
  });

  it('a value from the configuration overrides the default', () => {
    expect(parseFlagConfig('{"rum":false}')).toEqual({
      rum: false,
      'models.conversion': true,
      'chapters.moodle-import': true,
      'analytics.client': false,
    });
    expect(parseFlagConfig('{"models.conversion":false}')).toEqual({
      rum: true,
      'models.conversion': false,
      'chapters.moodle-import': true,
      'analytics.client': false,
    });
    expect(parseFlagConfig('{"chapters.moodle-import":false}')).toEqual({
      rum: true,
      'models.conversion': true,
      'chapters.moodle-import': false,
      'analytics.client': false,
    });
    // ADR 0008 R74: the browser collector is off by default (production until the DPO approves), on by configuration.
    expect(parseFlagConfig('{"analytics.client":true}')['analytics.client']).toBe(true);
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
        'analytics.client': true,
      }),
    ).toEqual({
      rum: false,
      'chapters.moodle-import': true,
      'analytics.client': true,
    });
    expect(Object.keys(webFlagValues(parseFlagConfig(undefined)))).toEqual(
      Object.entries(FLAGS)
        .filter(([, d]) => d.web)
        .map(([n]) => n),
    );
  });
});
