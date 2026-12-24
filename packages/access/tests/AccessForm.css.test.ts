import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the column that must give way at 200 % text (#727) is checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../src/AccessForm.module.css'), 'utf8');

describe('the dates of the access form at 200 % text', () => {
  it('#727: a column is never wider than its box', () => {
    expect(css).toMatch(/\.dates \{[^}]*minmax\(min\(100%, 12rem\), 1fr\)/);
  });
});
