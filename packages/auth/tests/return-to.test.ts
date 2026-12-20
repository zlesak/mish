import { describe, expect, it } from 'vitest';
import { safeReturnTo } from '../src/return-to';

const origin = 'https://mish.example';

describe('safeReturnTo (open-redirect guard)', () => {
  it.each([
    ['/models', '/models'],
    ['/models/new?x=1#top', '/models/new?x=1#top'],
    [`${origin}/chapters`, '/chapters'],
  ])('keeps a path of this origin: %s', (value, expected) => {
    expect(safeReturnTo(value, origin)).toBe(expected);
  });

  it.each([
    'https://evil.example/phish',
    '//evil.example/phish',
    '/\\evil.example',
    '\\\\evil.example',
    'javascript:alert(1)',
    'data:text/html,x',
    'models',
    '',
    // DEVCR-V4 MAJOR-1: dot segments resolve to a protocol-relative path.
    '/a/..//evil.com',
    '/..//evil.com',
    '/%2e%2e//evil.com',
    '/a/.%2e//evil.com',
    `${origin}/a/..//evil.com`,
    '/%2F%2Fevil.com',
    '%2F%2Fevil.com',
    '/%5Cevil.com',
    '%5Cevil.com',
    '/\t/evil.com',
    '/\n/evil.com',
    '\t//evil.com',
    ' //evil.com',
    'JavaScript:alert(1)',
    undefined,
    null,
    42,
  ])('anything else goes home: %s', (value) => {
    expect(safeReturnTo(value, origin)).toBe('/');
  });

  it('very long input (over 2048 characters) goes home', () => {
    expect(safeReturnTo(`/${'a'.repeat(2047)}`, origin)).toHaveLength(2048);
    expect(safeReturnTo(`/${'a'.repeat(5000)}`, origin)).toBe('/');
  });

  it('whatever it returns is a single-slash path of this origin', () => {
    const probes = ['/a/b/../c', '/./x', '/x?y=//z#//w', '/a/..//evil', '/%2e%2e/%2e%2e//evil', '/x/..%2f..%2f/evil'];
    for (const probe of probes) {
      const result = safeReturnTo(probe, origin);
      expect(result.startsWith('/') && !result.startsWith('//') && !result.startsWith('/\\'), probe).toBe(true);
      expect(new URL(result, origin).origin, probe).toBe(origin);
    }
    expect(safeReturnTo('/a/b/../c?x=1#h', origin)).toBe('/a/c?x=1#h');
  });
});
