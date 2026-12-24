import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the listing of results on a phone', () => {
  it('#727: a long name in the details of a row wraps', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/results/Results.module.css'), 'utf8');
    expect(css).toMatch(/\.meta dd \{[^}]*overflow-wrap: break-word/);
    // The label goes above the value where there is no room for both, and large text stacks the row.
    expect(css).toMatch(/\.meta div \{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/@container \(width < 16rem\)/);
  });
});
