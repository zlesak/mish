import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways at 320 px with 200 % text is in the stylesheet.
describe('the information page on a narrow window (#666)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/info/InfoPage.module.css'), 'utf8');

  it('a long word of a heading wraps', () => {
    expect(css).toMatch(/\.section h2 \{[^}]*overflow-wrap: break-word/);
  });
});
