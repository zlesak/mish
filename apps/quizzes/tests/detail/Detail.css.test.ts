import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the column that must give way at 200 % text (#727) is checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../../src/detail/Detail.module.css'), 'utf8');

describe('the parameters of a quiz at 200 % text', () => {
  it('#727: a column is never wider than its box', () => {
    expect(css).toMatch(/\.params \{[^}]*minmax\(min\(100%, 14rem\), 1fr\)/);
  });
});
