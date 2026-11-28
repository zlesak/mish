// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { isClientNavigation } from './useLinkNavigation';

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
    expect(isClientNavigation(click(), anchor('/informace#cookies'), origin)).toBe(true);
  });

  it('leaves the browser alone for other origins, new tabs, downloads, modifier keys and in-page fragments', () => {
    expect(isClientNavigation(click(), anchor('https://example.org/'), origin)).toBe(false);
    expect(isClientNavigation(click(), anchor('/x', { target: '_blank' }), origin)).toBe(false);
    expect(isClientNavigation(click(), anchor('/x', { download: '' }), origin)).toBe(false);
    expect(isClientNavigation(click({ ctrlKey: true }), anchor('/x'), origin)).toBe(false);
    expect(isClientNavigation(click({ button: 1 }), anchor('/x'), origin)).toBe(false);
    expect(isClientNavigation(click(), anchor(`${window.location.pathname}#main-content`), origin)).toBe(false);
  });
});
