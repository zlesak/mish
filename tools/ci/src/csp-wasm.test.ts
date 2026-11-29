// Static check of the one CSP widening of M2-12 (threat model T-B1-02, ADR 0005 R28): the HTML documents of the app may
// compile WebAssembly ('wasm-unsafe-eval', for the viewer's Meshopt decoder of converted models), nothing else changes.
// Read as text, so it runs without Docker; the live counterparts are infra/scripts/smoke.sh ("/" as a document, assets
// and the API as pages) and the e2e route sweep (e2e/lib/headers.ts: wasm only on text/html).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const template = read('infra/nginx/templates/default.conf.template');
const page = read('infra/nginx/snippets/headers-page.conf');
const document = read('infra/nginx/snippets/headers-document.conf');

/** `add_header <name> "<value>"` lines of a snippet (comments ignored). */
function headers(snippet: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, name = '', value = ''] of snippet.matchAll(/^\s*add_header\s+(\S+)\s+"([^"]*)"/gm))
    out.set(name, value);
  return out;
}

/** Directive → sources. */
function directives(csp: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const part of csp.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out.set(name, sources);
  }
  return out;
}

/**
 * Every `location` block with the snippets it includes directly, nested locations included (DEVCR-M2-12 MINOR-4): the
 * file is walked by brace depth, so `location ~ ^/remotes/[^/]+/static/` inside `location ^~ /remotes/` is its own
 * entry and the outer block does not get the inner block's includes.
 */
function includes(conf: string): { pattern: string; snippets: string[] }[] {
  const text = conf.replace(/#[^\n]*/g, '');
  const out: { pattern: string; snippets: string[] }[] = [];
  const header = /location\s+(?:~\*?|=|\^~)?\s*(\S+)\s*\{/g;
  for (const match of text.matchAll(header)) {
    let depth = 1;
    let i = match.index + match[0].length;
    let own = '';
    for (; i < text.length && depth > 0; i++) {
      const ch = text[i]!;
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
      else if (depth === 1) own += ch;
    }
    out.push({
      pattern: match[1]!,
      snippets: [...own.matchAll(/include\s+\/etc\/nginx\/snippets\/(\S+);/g)].map((m) => m[1]!),
    });
  }
  return out;
}

function cspProblems(pageSnippet: string, documentSnippet: string, conf: string): string[] {
  const problems: string[] = [];
  const p = headers(pageSnippet);
  const d = headers(documentSnippet);
  const pageCsp = directives(p.get('Content-Security-Policy') ?? '');
  const docCsp = directives(d.get('Content-Security-Policy') ?? '');
  if (pageCsp.size === 0 || docCsp.size === 0) problems.push('a snippet has no Content-Security-Policy');
  if (pageCsp.get('script-src')?.includes("'wasm-unsafe-eval'"))
    problems.push("headers-page.conf (assets, API) allows 'wasm-unsafe-eval'");
  for (const [name, sources] of docCsp) {
    const expected =
      name === 'script-src' ? [...(pageCsp.get(name) ?? []), "'wasm-unsafe-eval'"] : (pageCsp.get(name) ?? null);
    if (expected === null) problems.push(`headers-document.conf adds the directive ${name}`);
    else if (sources.join(' ') !== expected.join(' '))
      problems.push(`headers-document.conf ${name} is "${sources.join(' ')}", expected "${expected.join(' ')}"`);
  }
  for (const name of pageCsp.keys()) if (!docCsp.has(name)) problems.push(`headers-document.conf drops ${name}`);
  for (const [name, value] of d)
    if (name !== 'Content-Security-Policy' && p.get(name) !== value)
      problems.push(`headers-document.conf ${name} differs from headers-page.conf`);
  for (const csp of [pageCsp, docCsp])
    for (const unsafe of ["'unsafe-eval'", "'unsafe-inline'"])
      if (csp.get('script-src')?.includes(unsafe)) problems.push(`a script-src allows ${unsafe}`);
  const locations = includes(conf);
  // The shell's HTML document: `/`, /index.html and every client route reach `location = /index.html` (MAJOR-2).
  const doc = locations.find((l) => l.pattern === '/index.html');
  if (!doc?.snippets.includes('headers-document.conf') || doc.snippets.includes('headers-page.conf'))
    problems.push(
      'location = /index.html (the HTML document) must include headers-document.conf, not headers-page.conf',
    );
  const spa = locations.find((l) => l.pattern === '/' && l.snippets.includes('headers-common.conf'));
  if (!spa?.snippets.includes('headers-page.conf'))
    problems.push('location / (root files: page-init.js, mf-manifest.json, …) must keep headers-page.conf');
  for (const l of locations)
    if (l !== doc && l.snippets.includes('headers-document.conf'))
      problems.push(`location ${l.pattern} includes headers-document.conf (only the HTML document may)`);
  return problems;
}

describe("CSP 'wasm-unsafe-eval' only for the HTML document (M2-12)", () => {
  it('the repository config passes', () => {
    expect(cspProblems(page, document, template)).toEqual([]);
  });

  it("mutant: 'wasm-unsafe-eval' in the page policy (assets, API, remotes) is reported", () => {
    const wide = page.replace("script-src 'self';", "script-src 'self' 'wasm-unsafe-eval';");
    expect(cspProblems(wide, document, template)).toContain(
      "headers-page.conf (assets, API) allows 'wasm-unsafe-eval'",
    );
  });

  it("mutant: the document policy widened beyond 'wasm-unsafe-eval' or drifting from the page policy is reported", () => {
    const evalToo = document.replace("'wasm-unsafe-eval';", "'wasm-unsafe-eval' 'unsafe-eval';");
    expect(cspProblems(page, evalToo, template)).toContain("a script-src allows 'unsafe-eval'");
    const otherOrigin = document.replace("connect-src 'self' blob:", "connect-src 'self' blob: https:");
    expect(cspProblems(page, otherOrigin, template).join('\n')).toMatch(/connect-src/);
    const framed = document.replace('X-Frame-Options "DENY"', 'X-Frame-Options "SAMEORIGIN"');
    expect(cspProblems(page, framed, template)).toContain(
      'headers-document.conf X-Frame-Options differs from headers-page.conf',
    );
  });

  it('mutant: the document policy on another location (/api/, location /, nested /remotes/*/static/) is reported', () => {
    const onApi = template.replace(/(location \/api\/ \{[^}]*?)headers-page\.conf/, '$1headers-document.conf');
    expect(onApi).not.toBe(template);
    expect(cspProblems(page, document, onApi)).toContain(
      'location /api/ includes headers-document.conf (only the HTML document may)',
    );
    // MAJOR-2: location / also serves page-init.js, mf-manifest.json, … (not documents).
    const onRoot = template.replace(
      /(try_files \$uri \$uri\/ \/index\.html;[^}]*?)headers-page\.conf/,
      '$1headers-document.conf',
    );
    expect(onRoot).not.toBe(template);
    expect(cspProblems(page, document, onRoot)).toEqual(
      expect.arrayContaining([
        'location / (root files: page-init.js, mf-manifest.json, …) must keep headers-page.conf',
        'location / includes headers-document.conf (only the HTML document may)',
      ]),
    );
    // MINOR-4: a nested location is seen too.
    const nested = template.replace(
      /(location ~ \^\/remotes\/\[\^\/\]\+\/static\/ \{[^}]*?)headers-page\.conf/,
      '$1headers-document.conf',
    );
    expect(nested).not.toBe(template);
    expect(cspProblems(page, document, nested)).toContain(
      'location ^/remotes/[^/]+/static/ includes headers-document.conf (only the HTML document may)',
    );
  });

  it('mutant: the HTML document without the document policy is reported', () => {
    const plain = template.replace(/(location = \/index\.html \{[^}]*?)headers-document\.conf/, '$1headers-page.conf');
    expect(plain).not.toBe(template);
    expect(cspProblems(page, document, plain)).toContain(
      'location = /index.html (the HTML document) must include headers-document.conf, not headers-page.conf',
    );
  });
});
