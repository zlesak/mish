import { describe, expect, it } from 'vitest';
import { DEFAULT_PORT, resolvePort } from './configure-app';

// The shell dev server owns 3000 (Keycloak realm redirect URI) and proxies /api to the API on 3100.
describe('resolvePort', () => {
  it('defaults to 3100, not the shell dev port 3000', () => {
    expect(DEFAULT_PORT).toBe(3100);
    expect(resolvePort({})).toBe(3100);
  });

  it('uses PORT when set', () => {
    expect(resolvePort({ PORT: '8081' })).toBe(8081);
  });

  it('rejects a PORT that is not a port number', () => {
    expect(() => resolvePort({ PORT: 'abc' })).toThrow(/PORT/);
    expect(() => resolvePort({ PORT: '70000' })).toThrow(/PORT/);
  });
});
