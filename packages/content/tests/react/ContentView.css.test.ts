import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout and no paper: the print rules are checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../../src/react/ContentView.module.css'), 'utf8');

describe('a wide table on paper', () => {
  it('#727: takes the whole width before it breaks words', () => {
    const print = css.slice(css.indexOf('@media print'));
    expect(print).toMatch(/\.content \{[^}]*max-inline-size: none/);
    expect(print).toMatch(/\.table \{[^}]*inline-size: 100%;/);
  });
});
