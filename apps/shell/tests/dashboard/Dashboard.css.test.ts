import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../../src/dashboard/Dashboard.module.css'), 'utf8');

describe('the overview after sign-in on a phone', () => {
  it('#727: one column of the blocks and of a row is never wider than the page', () => {
    expect(css).not.toMatch(/grid-template-columns: 1fr;/);
    expect(css).toMatch(/\.name \{[^}]*overflow-wrap: break-word/);
    expect(css).toMatch(/\.meta \{[^}]*overflow-wrap: break-word/);
  });

  it('#662: no separator glyph between the numbers, which a screen reader would read and a line end would strand', () => {
    expect(css).not.toContain('·');
  });
});
