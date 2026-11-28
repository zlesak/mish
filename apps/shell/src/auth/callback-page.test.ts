// @vitest-environment jsdom
// The static callback page of the hidden-frame restore and the re-login popup (public/auth-callback.js, R16).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Each test imports a fresh @mish/auth (vi.resetModules); on a loaded machine (turbo runs every package at once, a busy
// Docker VM) the first import can take seconds, which is not a failure of the code under test (DEVCR-V4 MINOR-5).
vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

const script = readFileSync(path.resolve(import.meta.dirname, '../../public/auth-callback.js'), 'utf8');
const run = () => new Function(script)();
const callbackUrl = '/auth-callback.html#state=s-1&session_state=x&code=SECRET-CODE';

afterEach(() => {
  vi.restoreAllMocks();
  delete (window as { opener?: unknown }).opener;
  window.history.replaceState(null, '', '/');
});

function target(property: 'opener' | 'parent') {
  const postMessage = vi.fn();
  Object.defineProperty(window, property, { value: { postMessage }, configurable: true });
  return postMessage;
}

describe('auth-callback page', () => {
  it('hands the URL to the opener (popup) with targetOrigin = its own origin, then drops code and state', () => {
    window.history.replaceState(null, '', callbackUrl);
    const postMessage = target('opener');
    const log = vi.spyOn(console, 'log');
    const warn = vi.spyOn(console, 'warn');
    run();
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'mish:auth-callback', url: `${window.location.origin}${callbackUrl}` },
      window.location.origin,
    );
    expect(postMessage.mock.calls[0]![1]).not.toBe('*');
    expect(window.location.search + window.location.hash).toBe('');
    expect(window.location.href).not.toContain('SECRET-CODE');
    expect(localStorage.length + sessionStorage.length).toBe(0);
    expect(log).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('in the hidden frame it posts to the parent', () => {
    window.history.replaceState(null, '', callbackUrl);
    const parent = Object.getOwnPropertyDescriptor(window, 'parent');
    const postMessage = target('parent');
    try {
      run();
    } finally {
      if (parent) Object.defineProperty(window, 'parent', parent);
    }
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'mish:auth-callback' }),
      window.location.origin,
    );
  });

  it('opened directly (no opener, no parent): posts nothing, still drops the code', () => {
    window.history.replaceState(null, '', callbackUrl);
    const post = vi.spyOn(window, 'postMessage');
    run();
    expect(post).not.toHaveBeenCalled();
    expect(window.location.search + window.location.hash).toBe('');
  });
});
