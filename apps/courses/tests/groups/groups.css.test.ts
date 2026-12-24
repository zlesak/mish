import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the detail of a group on a phone', () => {
  it('#727: a long name of the group or a member wraps', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/groups/groups.module.css'), 'utf8');
    expect(css).toMatch(/\.card \{[^}]*overflow-wrap: anywhere/);
  });
});
