import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { callbackCsp, documentCsp, policyFor, productionCsp } from '../src/serve';

describe('release server headers (mirror of infra/nginx)', () => {
  it('pages keep frame-ancestors none; only the sign-in callback page may be framed by this origin', () => {
    expect(productionCsp()).toContain("frame-ancestors 'none'");
    const callback = callbackCsp();
    expect(callback).toContain("frame-ancestors 'self'");
    expect(callback).toContain("script-src 'self'");
    expect(callback).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
  });

  it("HTML documents get the page policy plus 'wasm-unsafe-eval' (Meshopt decoder, M2-12); other files do not", () => {
    expect(documentCsp()).toBe(productionCsp().replace("script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';"));
    expect(productionCsp()).not.toContain('wasm-unsafe-eval');
  });

  it('the document policy goes by what nginx serves: index.html and the SPA fallback, not every .html or root file', () => {
    const root = '/srv/release';
    const at = (file: string) => path.join(root, file);
    expect(policyFor('/', at('index.html'), root)).toBe('document');
    expect(policyFor('/index.html', at('index.html'), root)).toBe('document');
    expect(policyFor('/models/abc', at('index.html'), root)).toBe('document');
    expect(policyFor('/page-init.js', at('page-init.js'), root)).toBe('page');
    expect(policyFor('/mf-manifest.json', at('mf-manifest.json'), root)).toBe('page');
    expect(policyFor('/page-init.css', at('page-init.css'), root)).toBe('page');
    expect(policyFor('/remotes/models/index.html', at('remotes/models/index.html'), root)).toBe('page');
    expect(policyFor('/auth-callback.html', at('auth-callback.html'), root)).toBe('callback');
  });
});
