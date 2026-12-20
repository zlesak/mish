// @vitest-environment jsdom
// public/page-init.js: the one blocking script of index.html (same origin, CSP script-src 'self', no inline script).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { COOKIES_KEY, THEME_KEY } from '../../src/prefs/storage';

const script = readFileSync(path.resolve(import.meta.dirname, '../../public/page-init.js'), 'utf8');
const html = readFileSync(path.resolve(import.meta.dirname, '../../index.html'), 'utf8');
const run = () => new Function(script)();
const root = document.documentElement;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
  root.removeAttribute('data-theme');
  root.removeAttribute('data-prerender');
  window.history.replaceState(null, '', '/');
});

describe('page-init.js', () => {
  it('index.html loads it from its own origin before the body, and has no inline script', () => {
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)];
    expect(scripts.map(([tag]) => tag)).toEqual(['<script src="/page-init.js"></script>']);
    expect(scripts.every(([, body]) => body!.trim() === '')).toBe(true);
    expect(html.indexOf('/page-init.js')).toBeLessThan(html.indexOf('<body'));
    // The rule that hides the pre-rendered landing elsewhere is a static same-origin stylesheet in the head too.
    expect(html).toContain('<link rel="stylesheet" href="/page-init.css" />');
    expect(html.indexOf('/page-init.css')).toBeLessThan(html.indexOf('<body'));
  });

  it.each(['light', 'dark'])('applies the remembered mode "%s" before the first paint', (mode) => {
    localStorage.setItem(THEME_KEY, mode);
    run();
    expect(root.dataset['theme']).toBe(mode);
  });

  it.each([['system'], ['purple'], [null]])('leaves %s to the system (no data-theme)', (mode) => {
    if (mode !== null) localStorage.setItem(THEME_KEY, mode);
    run();
    expect(root.hasAttribute('data-theme')).toBe(false);
  });

  it('works without storage (private mode, blocked site data)', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(run).not.toThrow();
    expect(root.hasAttribute('data-theme')).toBe(false);
  });

  it('hides the pre-rendered landing on every path but the landing (index.html is the SPA fallback)', () => {
    run();
    expect(root.hasAttribute('data-prerender')).toBe(false);
    for (const at of ['/info', '/models', '/models/sample', '/does-not-exist', '/info?x=1#cookies']) {
      root.removeAttribute('data-prerender');
      window.history.replaceState(null, '', at);
      run();
      expect(root.dataset['prerender'], at).toBe('hidden');
    }
  });

  // The static <title> names the landing page; elsewhere it is only the site name until the app sets the page's.
  it('on any other path the landing title becomes the plain site name', () => {
    document.title = 'MISH – Anatomie ve třech rozměrech';
    run();
    expect(document.title).toBe('MISH – Anatomie ve třech rozměrech');
    window.history.replaceState(null, '', '/info');
    run();
    expect(document.title).toBe('MISH');
  });

  it('reads nothing else (the cookie notice is decided by the app, not before the paint)', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem');
    run();
    expect(get.mock.calls.map(([key]) => key)).toEqual([THEME_KEY]);
    expect(get).not.toHaveBeenCalledWith(COOKIES_KEY);
  });
});
