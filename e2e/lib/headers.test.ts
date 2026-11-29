import { describe, expect, it } from 'vitest';
import { cspDirectives, securityHeaderProblems } from './headers';

const PAGE_CSP =
  "default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const CALLBACK_CSP =
  "default-src 'none'; script-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";
const common = {
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'accelerometer=(), camera=(), geolocation=(), microphone=(), fullscreen=(self)',
};
const page = { ...common, 'content-security-policy': PAGE_CSP, 'x-frame-options': 'DENY' };
const callback = { ...common, 'content-security-policy': CALLBACK_CSP, 'x-frame-options': 'SAMEORIGIN' };

describe('cspDirectives', () => {
  it('splits a policy into directives with their sources', () => {
    expect(cspDirectives("default-src 'self'; frame-ancestors 'none' ;img-src 'self' data:")).toEqual(
      new Map([
        ['default-src', ["'self'"]],
        ['frame-ancestors', ["'none'"]],
        ['img-src', ["'self'", 'data:']],
      ]),
    );
  });
});

describe('securityHeaderProblems', () => {
  it('accepts an app page with the production headers', () => {
    expect(securityHeaderProblems('/models', page)).toEqual([]);
  });

  it('accepts the sign-in callback page, the one path that may be framed by the app itself', () => {
    expect(securityHeaderProblems('/auth-callback.html', callback)).toEqual([]);
    expect(securityHeaderProblems('/auth-callback.js', callback)).toEqual([]);
  });

  it('reports a missing CSP (the mutant of the W14 Done list)', () => {
    const { 'content-security-policy': _, ...withoutCsp } = page;
    expect(securityHeaderProblems('/', withoutCsp)).toContain('/: no Content-Security-Policy');
  });

  it("reports frame-ancestors 'self' anywhere but the callback, and 'none' on the callback", () => {
    expect(securityHeaderProblems('/', { ...page, 'content-security-policy': CALLBACK_CSP })).toContain(
      "/: frame-ancestors 'self', expected 'none'",
    );
    expect(
      securityHeaderProblems('/auth-callback.html', { ...callback, 'content-security-policy': PAGE_CSP }),
    ).toContain("/auth-callback.html: frame-ancestors 'none', expected 'self'");
  });

  it('reports a CSP without frame-ancestors, script-src or object-src, and an unsafe script source', () => {
    expect(securityHeaderProblems('/', { ...page, 'content-security-policy': "default-src 'self'" })).toEqual([
      '/: CSP has no frame-ancestors',
      "/: CSP has no object-src 'none'",
    ]);
    expect(
      securityHeaderProblems('/', {
        ...page,
        'content-security-policy': `${PAGE_CSP}; script-src 'self' 'unsafe-inline'`,
      }),
    ).toContain("/: script-src allows 'unsafe-inline'");
  });

  it('reports X-Frame-Options that disagree with frame-ancestors and missing common headers', () => {
    expect(securityHeaderProblems('/', { ...page, 'x-frame-options': 'SAMEORIGIN' })).toEqual([
      '/: X-Frame-Options SAMEORIGIN, expected DENY',
    ]);
    const { 'strict-transport-security': _h, 'x-content-type-options': _n, ...bare } = page;
    expect(securityHeaderProblems('/', bare)).toEqual([
      '/: no Strict-Transport-Security',
      '/: X-Content-Type-Options missing, expected nosniff',
    ]);
  });

  it('reports a missing or weaker Referrer-Policy and a Permissions-Policy that does not switch off camera and mic', () => {
    const { 'referrer-policy': _r, 'permissions-policy': _p, ...bare } = page;
    expect(securityHeaderProblems('/', bare)).toEqual([
      '/: Referrer-Policy missing, expected strict-origin-when-cross-origin',
      '/: Permissions-Policy missing',
    ]);
    expect(
      securityHeaderProblems('/', { ...page, 'referrer-policy': 'unsafe-url', 'permissions-policy': 'camera=(self)' }),
    ).toEqual([
      '/: Referrer-Policy unsafe-url, expected strict-origin-when-cross-origin',
      '/: Permissions-Policy does not disable camera=()',
      '/: Permissions-Policy does not disable microphone=()',
    ]);
  });

  it("allows script-src 'wasm-unsafe-eval' only on an HTML document (M2-12), never 'unsafe-eval'", () => {
    const wasm = PAGE_CSP.replace("script-src 'self'", "script-src 'self' 'wasm-unsafe-eval'");
    const doc = { ...page, 'content-security-policy': wasm, 'content-type': 'text/html; charset=utf-8' };
    expect(securityHeaderProblems('/models', doc)).toEqual([]);
    expect(securityHeaderProblems('/static/js/main.js', { ...doc, 'content-type': 'text/javascript' })).toEqual([
      "/static/js/main.js: script-src allows 'wasm-unsafe-eval' outside an HTML document",
    ]);
    const { 'content-type': _, ...untyped } = doc;
    expect(securityHeaderProblems('/api/models', untyped)).toContain(
      "/api/models: script-src allows 'wasm-unsafe-eval' outside an HTML document",
    );
  });
});
