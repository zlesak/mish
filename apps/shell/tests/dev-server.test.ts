import { describe, expect, it } from 'vitest';
import config from '../rsbuild.config';

// The Keycloak realm trusts http://localhost:3000/* for the shell; the API dev server runs on 3100.
describe('shell dev server', () => {
  it('stays on port 3000 instead of drifting to a free port', () => {
    expect(config.server?.port).toBe(3000);
    expect(config.server?.strictPort).toBe(true);
  });

  it('proxies /api to the API dev server on 3100', () => {
    expect(config.server?.proxy).toEqual({ '/api': 'http://localhost:3100' });
  });
});
