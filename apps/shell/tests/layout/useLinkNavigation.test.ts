// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isClientNavigation, isServerPath } from '../../src/layout/useLinkNavigation';

const origin = window.location.origin;
function anchor(href: string, attrs: Record<string, string> = {}) {
  const a = document.createElement('a');
  a.href = href;
  for (const [k, v] of Object.entries(attrs)) a.setAttribute(k, v);
  return a;
}
const click = (init: MouseEventInit = {}) => new MouseEvent('click', { button: 0, ...init });

describe('client-side link navigation', () => {
  it('takes plain same-origin links', () => {
    expect(isClientNavigation(click(), anchor('/models'), origin)).toBe(true);
    expect(isClientNavigation(click(), anchor('/info#cookies'), origin)).toBe(true);
  });

  it('leaves the browser alone for other origins, new tabs, downloads, modifier keys and in-page fragments', () => {
    expect(isClientNavigation(click(), anchor('https://example.org/'), origin)).toBe(false);
    expect(isClientNavigation(click(), anchor('/x', { target: '_blank' }), origin)).toBe(false);
    expect(isClientNavigation(click(), anchor('/x', { download: '' }), origin)).toBe(false);
    expect(isClientNavigation(click({ ctrlKey: true }), anchor('/x'), origin)).toBe(false);
    expect(isClientNavigation(click({ button: 1 }), anchor('/x'), origin)).toBe(false);
    expect(isClientNavigation(click(), anchor(`${window.location.pathname}#main-content`), origin)).toBe(false);
  });

  it('leaves a link inside an editable area alone: in the chapter editor a click places the caret, it is no navigation', () => {
    const editor = document.createElement('div');
    editor.setAttribute('contenteditable', 'true');
    const link = anchor('/chapters/c9');
    editor.append(link);
    document.body.append(editor);
    try {
      expect(isClientNavigation(click(), link, origin)).toBe(false);
      // A read-only rendering of the same content (the reader) still navigates.
      editor.setAttribute('contenteditable', 'false');
      expect(isClientNavigation(click(), link, origin)).toBe(true);
    } finally {
      editor.remove();
    }
  });
});

// DEVCR-V5 MAJOR 2: "Spravovat účet" (/auth/realms/mish/account) became a router navigation and showed the shell's
// 404. Paths the server answers itself must load as documents.
describe('paths the SPA does not serve load as documents', () => {
  it.each([
    '/auth/realms/mish/account',
    '/auth/',
    '/api/health',
    '/auth-callback.html',
    '/release.json',
    '/robots.txt',
    '/healthz',
    '/static/font/x.woff2',
    '/remotes/models/remoteEntry.js',
  ])('%s is not a client navigation', (href) => {
    expect(isClientNavigation(click(), anchor(href), origin)).toBe(false);
    expect(isServerPath(new URL(href, origin).pathname)).toBe(true);
  });

  it.each(['/', '/models', '/models/new', '/info', '/profile', '/sign-in', '/authors', '/apis'])(
    '%s stays in the SPA',
    (href) => {
      expect(isServerPath(href)).toBe(false);
    },
  );

  it('every location nginx serves besides the SPA fallback is a server path (one list, checked against the template)', () => {
    const template = readFileSync(
      path.resolve(import.meta.dirname, '../../../../infra/nginx/templates/default.conf.template'),
      'utf8',
    );
    // A regex location may be quoted ("^/auth/admin(?:[/;]|$)" has `;` and `|`, #369): the quotes are not part of it.
    const locations = [...template.matchAll(/^\s*location\s+(?:=|\^~|~\*?)?\s*(\S+)\s*\{/gm)].map(([, at]) =>
      at!.replace(/^"(.*)"$/, '$1'),
    );
    expect(locations.length).toBeGreaterThan(5);
    // A regex location: a sample path it matches.
    const sample = (at: string) =>
      at.startsWith('^')
        ? at
            .replace(/^\^/, '')
            .replace(/\\\./g, '.')
            .replace(/\(html\|js\)\$$/, 'html')
            .replace(/[[(].*$/, '')
        : at;
    const notCovered = locations
      // Named locations (`@upload_too_large`) are internal targets of error_page, never reached by a URI.
      .filter((at) => at !== '/' && !at.startsWith('@'))
      .map(sample)
      .filter((at) => !isServerPath(at));
    expect(notCovered).toEqual([]);
  });
});
