import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the open list inside the screen (#727) is checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../../src/primitives/Select/Select.module.css'), 'utf8');

describe('the open list of a select on a phone', () => {
  it('#727: a long option wraps and the list is not wider than the screen', () => {
    expect(css).toMatch(/\.popover \{[^}]*max-inline-size: calc\(100vw/);
    expect(css).toMatch(/\.option \{[^}]*overflow-wrap: anywhere/);
  });
});
