import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the side contents under the header and above the cookie bar is in the stylesheet.
describe('contents at the side (#666)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/layout/Contents.module.css'), 'utf8');

  it('sticks under the header and ends above the cookie bar', () => {
    expect(css).toMatch(/position: sticky/);
    expect(css).toMatch(/inset-block-start: calc\(var\(--mish-header-offset, 0rem\)/);
    expect(css).toMatch(/max-block-size:[^;]*var\(--mish-cookie-bar-height, 0rem\)/);
    expect(css).toMatch(/overflow-y: auto/);
  });

  it('is not printed', () => {
    expect(css).toMatch(/@media print \{[^@]*\.nav \{[^}]*display: none/);
  });

  it('gives the text the whole width of the paper', () => {
    expect(css).toMatch(/@media print \{[\s\S]*\.text \{[^}]*max-inline-size: none/);
  });
});

describe('widths of the pages of #666', () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');

  it('a profile without contents starts where its heading does', () => {
    expect(read('profile/ProfilePage.module.css')).not.toMatch(/margin-inline: auto/);
  });

  it('paper takes the whole width in the profile and the documentation too', () => {
    expect(read('profile/ProfilePage.module.css')).toMatch(/@media print \{[^@]*\.stack[^}]*max-inline-size: none/);
    expect(read('docs/Docs.module.css')).toMatch(/@media print \{[^@]*\.reading[^}]*max-inline-size: none/);
  });

  it('the search of the documentation takes the width there is', () => {
    expect(read('docs/Docs.module.css')).toMatch(/\.tools > :first-child \{[^}]*flex: 1 1 18rem/);
  });
});

// NAV-021: the column beside the contents ends where the page does.
describe('the width of a page with contents on a computer', () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');

  it('#992: the column of the text is not capped', () => {
    expect(read('layout/Contents.module.css')).toMatch(
      /@media screen and \(width >= 64rem\) \{\s*\.text \{\s*max-inline-size: none;/,
    );
  });

  it('#992: the running text of the information page keeps its measure', () => {
    expect(read('info/InfoPage.module.css')).toMatch(
      /\.section p:not\(\.placeholder\) \{\s*max-inline-size: var\(--mish-size-measure\)/,
    );
  });
});
