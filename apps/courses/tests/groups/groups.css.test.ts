import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the detail of a group on a phone', () => {
  it('#727: a long login of a member wraps, the card itself breaks no word', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/groups/groups.module.css'), 'utf8');
    expect(css).toMatch(/\.login \{[^}]*overflow-wrap: break-word/);
    expect(css).not.toMatch(/\.card \{[^}]*overflow-wrap/);
  });
});
