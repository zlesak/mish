// @vitest-environment jsdom
// public/page-init.js: the one blocking script of index.html (same origin, CSP script-src 'self', no inline script).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COOKIES_KEY, LANGUAGE_KEY, THEME_KEY } from '../../src/prefs/storage';

const script = readFileSync(path.resolve(import.meta.dirname, '../../public/page-init.js'), 'utf8');
const html = readFileSync(path.resolve(import.meta.dirname, '../../index.html'), 'utf8');
const run = () => new Function(script)();
const root = document.documentElement;

// Each run of the script listens anew; a test must not hear the listeners of the ones before it.
const listening: Parameters<typeof window.removeEventListener>[] = [];
beforeEach(() => {
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    listening.push([type, listener, options]);
    add(type, listener, options);
  });
});
afterEach(() => listening.splice(0).forEach((args) => window.removeEventListener(...args)));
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

  // A start-up file that does not arrive leaves the app unstarted, at another address with nothing to see (#647).
  describe('a file of the shell that does not arrive', () => {
    const arrives = (tag: 'script' | 'link', src: string) => {
      const element = document.createElement(tag);
      element.setAttribute(tag === 'script' ? 'src' : 'href', src);
      document.head.append(element);
      element.dispatchEvent(new Event('error'));
      element.remove();
    };
    const page = () => {
      document.body.innerHTML = '<div id="root"><div data-prerendered="">Landing</div></div>';
    };

    it('says so and offers a reload', () => {
      const reload = vi.fn();
      vi.stubGlobal('location', Object.assign(new URL('https://app/models'), { reload }));
      page();
      run();
      arrives('script', '/static/js/async/7d.50aa.js');
      arrives('script', '/static/js/index.e0c7.js');
      const alerts = document.querySelectorAll('[role="alert"]');
      expect(alerts).toHaveLength(1);
      expect(alerts[0]!.textContent).toContain('Stránku se nepodařilo načíst.');
      expect(document.querySelector('[data-prerendered]')).toBeNull();
      document.querySelector('button')!.click();
      expect(reload).toHaveBeenCalledOnce();
      vi.unstubAllGlobals();
    });

    it('in the remembered language', () => {
      localStorage.setItem(LANGUAGE_KEY, 'en');
      window.history.replaceState(null, '', '/models');
      page();
      run();
      arrives('script', '/static/js/index.e0c7.js');
      expect(document.querySelector('[role="alert"]')!.textContent).toContain('The page could not be loaded.');
    });

    it.each([
      ['the landing page was asked for', '/', 'script', '/static/js/index.e0c7.js'],
      ['it is a remote’s, which the app reports itself', '/models', 'script', '/remotes/models/remoteEntry.js'],
      ['it is a stylesheet', '/models', 'link', '/static/css/async/n3.css'],
    ] as const)('stays silent when %s', (_, at, tag, src) => {
      window.history.replaceState(null, '', at);
      page();
      run();
      arrives(tag, src);
      expect(document.querySelector('[role="alert"]')).toBeNull();
    });

    it('stays silent once the app has rendered', () => {
      window.history.replaceState(null, '', '/models');
      document.body.innerHTML = '<div id="root"><main>Models</main></div>';
      run();
      arrives('script', '/static/js/async/d0.js');
      expect(document.querySelector('[role="alert"]')).toBeNull();
    });
  });

  it('reads nothing else (the cookie notice is decided by the app, not before the paint)', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem');
    run();
    expect(get.mock.calls.map(([key]) => key)).toEqual([THEME_KEY]);
    expect(get).not.toHaveBeenCalledWith(COOKIES_KEY);
  });
});
