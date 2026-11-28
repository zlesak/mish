import { describe, expect, it } from 'vitest';
import { FLAGS, FlagConfigError, parseFlagConfig, webFlagValues } from './index.js';

describe('typed flag list and FEATURE_FLAGS (R22, KD-05)', () => {
  it('every flag has a default, an owner issue and a removal condition (PR-02: a flag is temporary)', () => {
    for (const [name, def] of Object.entries(FLAGS)) {
      expect(name).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(typeof def.default).toBe('boolean');
      expect(def.issue).toMatch(/^#\d+$/);
      expect(def.removeWhen.length).toBeGreaterThan(10);
    }
  });

  it('no FEATURE_FLAGS = the typed defaults', () => {
    expect(parseFlagConfig(undefined)).toEqual({ rum: true });
    expect(parseFlagConfig('')).toEqual({ rum: true });
  });

  it('a value from the configuration overrides the default', () => {
    expect(parseFlagConfig('{"rum":false}')).toEqual({ rum: false });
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
    expect(webFlagValues({ rum: false })).toEqual({ rum: false });
    expect(Object.keys(webFlagValues(parseFlagConfig(undefined)))).toEqual(
      Object.entries(FLAGS)
        .filter(([, d]) => d.web)
        .map(([n]) => n),
    );
  });
});
