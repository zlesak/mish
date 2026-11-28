import { describe, expect, it } from 'vitest';
import { callbackCsp, productionCsp } from './serve';

describe('release server headers (mirror of infra/nginx)', () => {
  it('pages keep frame-ancestors none; only the sign-in callback page may be framed by this origin', () => {
    expect(productionCsp()).toContain("frame-ancestors 'none'");
    const callback = callbackCsp();
    expect(callback).toContain("frame-ancestors 'self'");
    expect(callback).toContain("script-src 'self'");
    expect(callback).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
  });
});
