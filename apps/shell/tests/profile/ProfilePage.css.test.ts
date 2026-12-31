import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the account in the profile on a phone', () => {
  it('#727: a long name of the user wraps', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/profile/ProfilePage.module.css'), 'utf8');
    expect(css).toMatch(/\.name dd \{[^}]*overflow-wrap: break-word/);
  });
});

// NAV-021: on a computer the panels reach the edges of the page, only the lines of their text keep the measure.
describe('the width of the profile on a computer', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/profile/ProfilePage.module.css'), 'utf8');

  it('#992: the profile without contents is not capped and the running text is', () => {
    expect(css).toMatch(/@media screen and \(width >= 64rem\) \{\s*\.stack \{\s*max-inline-size: none;/);
    expect(css).toMatch(/\.stack p,\s*\.learner p \{\s*max-inline-size: var\(--mish-size-measure\)/);
  });
});
