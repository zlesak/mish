import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the wrapping of the panel's heading is checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../../src/reader/AccessPanel.module.css'), 'utf8');

describe('the panels of access and collaborators at 320 px and 200 % text', () => {
  it('#727: the heading of one long word ("Spolupracovníci") wraps', () => {
    expect(css).toMatch(/\.title \{[^}]*overflow-wrap: break-word/);
  });
});
