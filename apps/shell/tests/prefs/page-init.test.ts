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
    const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi)];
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

  // The pre-rendered page is Czech: somebody who chose English must not see it give way to English.
  it('hides the pre-rendered landing also on the landing page when English is chosen', () => {
    document.title = 'MISH – Anatomie ve třech rozměrech';
    localStorage.setItem(LANGUAGE_KEY, 'en');
    run();
    expect(root.dataset['prerender']).toBe('hidden');
    expect(document.title).toBe('MISH');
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
    const fails = (tag: 'script' | 'link', src: string, entry = false) => {
      const element = document.createElement(tag);
      element.setAttribute(tag === 'script' ? 'src' : 'href', src);
      if (entry) element.setAttribute('defer', '');
      if (tag === 'link') element.setAttribute('rel', 'stylesheet');
      document.head.append(element);
      element.dispatchEvent(new Event('error'));
      element.remove();
    };
    const entryFails = () => fails('script', '/static/js/index.e0c7.js', true);
    // What src/index.ts says when the app's code, its stylesheets included, cannot be loaded.
    const startFails = () => window.dispatchEvent(new Event('mish:unstarted'));
    const page = (at = '/models') => {
      window.history.replaceState(null, '', at);
      document.body.innerHTML = '<div id="root"><div data-prerendered="">Landing</div></div>';
      run();
    };
    const said = () => document.querySelector('[role="alert"]')?.textContent ?? null;

    it.each([
      ['the entry script does not arrive', entryFails],
      ['the start of the app is given up', startFails],
    ])('says so and offers a reload when %s', (_, fail) => {
      const reload = vi.fn();
      vi.stubGlobal('location', Object.assign(new URL('https://app/models'), { reload }));
      document.body.innerHTML = '<div id="root"><div data-prerendered="">Landing</div></div>';
      run();
      fail();
      fail();
      expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
      expect(said()).toContain('Stránku se nepodařilo načíst.');
      expect(document.querySelector('[data-prerendered]')).toBeNull();
      document.querySelector('button')!.click();
      expect(reload).toHaveBeenCalledOnce();
      vi.unstubAllGlobals();
    });

    it('waits for the document it writes into', () => {
      const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading');
      page();
      entryFails();
      expect(said()).toBeNull();
      state.mockRestore();
      document.dispatchEvent(new Event('DOMContentLoaded'));
      expect(said()).toContain('Stránku se nepodařilo načíst.');
    });

    it('in the remembered language', () => {
      localStorage.setItem(LANGUAGE_KEY, 'en');
      page();
      startFails();
      expect(said()).toContain('The page could not be loaded.');
      expect(document.querySelector('[role="alert"]')!.getAttribute('lang')).toBe('en');
    });

    // The app may start all the same: whether it did is what 'mish:unstarted' answers.
    it.each([
      ['a chunk', 'script', '/static/js/async/9.332a.js'],
      ['a stylesheet', 'link', '/static/css/async/k.0243.css'],
      ['a remote’s file, which the app reports itself', 'script', '/remotes/models/remoteEntry.js'],
    ] as const)('stays silent about %s alone', (_, tag, src) => {
      page();
      fails(tag, src);
      expect(said()).toBeNull();
    });

    it('stays silent on the landing page, which is what was asked for', () => {
      page('/');
      entryFails();
      startFails();
      expect(said()).toBeNull();
    });

    it('says so on the landing page too where English hides it', () => {
      localStorage.setItem(LANGUAGE_KEY, 'en');
      page('/');
      startFails();
      expect(said()).toContain('The page could not be loaded.');
    });

    it('stays silent once the app has rendered', () => {
      window.history.replaceState(null, '', '/models');
      document.body.innerHTML = '<div id="root"><main>Models</main></div>';
      run();
      startFails();
      expect(said()).toBeNull();
    });
  });

  it('reads nothing else (the cookie notice is decided by the app, not before the paint)', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem');
    run();
    expect(get.mock.calls.map(([key]) => key)).toEqual([THEME_KEY, LANGUAGE_KEY]);
    expect(get).not.toHaveBeenCalledWith(COOKIES_KEY);
  });

  it('notes what was pressed with a pointer, not what a key went to', () => {
    run();
    const button = document.body.appendChild(document.createElement('button'));
    button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    document.body.dispatchEvent(new Event('keydown', { bubbles: true }));
    expect((root as { pressedOn?: EventTarget }).pressedOn).toBe(button);
    button.remove();
  });

  it.each(['pointerdown', 'keydown'])('notes a %s from before the application runs', (type) => {
    document.documentElement.removeAttribute('data-pressed');
    run();
    expect(document.documentElement.hasAttribute('data-pressed')).toBe(false);
    window.dispatchEvent(new Event(type));
    expect(document.documentElement.hasAttribute('data-pressed')).toBe(true);
  });
});
