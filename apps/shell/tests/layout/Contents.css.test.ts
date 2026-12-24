import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the side contents under the header and above the cookie bar is in the stylesheet.
describe('contents at the side (#666)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/layout/Contents.module.css'), 'utf8');

  it('sticks under the header and ends above the cookie bar', () => {
    expect(css).toMatch(/position: sticky/);
    expect(css).toMatch(/inset-block-start: calc\(var\(--mish-header-offset, 0rem\)/);
    expect(css).toMatch(/max-block-size:[^;]*var\(--mish-cookie-bar-height, 0rem\)/);
    expect(css).toMatch(/overflow-y: auto/);
  });

  it('is not printed', () => {
    expect(css).toMatch(/@media print \{[^@]*\.nav \{[^}]*display: none/);
  });
});
