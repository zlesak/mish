import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('"Moje studium" in the profile on a phone', () => {
  it('#727: a long name of a quiz wraps in its cell, a heading of the table breaks no word', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/profile/MyStudy.module.css'), 'utf8');
    expect(css).toMatch(/\.table tbody th \{[^}]*min-inline-size: 9rem/);
    expect(css).toMatch(/\.table tr > th:first-child \{[^}]*padding-inline: 0 var\(--mish-space-2\)/);
    expect(css).toMatch(/\.table thead th\.number \{[^}]*white-space: normal/);
    expect(css).toMatch(/\.table thead th \{[^}]*overflow-wrap: normal/);
    expect(css).not.toMatch(/\.panel \{[^}]*overflow-wrap/);
  });

  it('#727: a count is never wider than its box at 200 % text', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/profile/MyStudy.module.css'), 'utf8');
    expect(css).toMatch(/\.counts div \{[^}]*min-inline-size: min\(100%, 10rem\)/);
  });
});

describe('the results of "Moje studium" on a narrow window (#666)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/profile/MyStudy.module.css'), 'utf8');

  it('the table becomes a list of pairs; its headings stay for a screen reader', () => {
    expect(css).toMatch(/\.results \{[^}]*container-type: inline-size/);
    expect(css).toMatch(/@container \(width < 30rem\) \{/);
    expect(css).toMatch(/\.pairs thead \{[^}]*clip-path: inset\(50%\)/);
    expect(css).toMatch(/\.cellLabel \{[^}]*display: none/);
  });

  it('a number wraps with its label too: the rule of the wide table must not win', () => {
    // as specific as `.table .number` or more, and later
    expect(css).toMatch(/\.pairs tbody \.number \{[^}]*white-space: normal/);
  });
});

// jsdom has no layout and applies no stylesheet: the rule that keeps the page still is checked in the stylesheet.
describe('the profile while its panels load (#666)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/profile/ProfilePage.module.css'), 'utf8');

  it('draws nothing under a waiting panel, so nothing seen moves when the answer comes; not for ever', () => {
    expect(css).toMatch(
      /\.anchor:has\(\[data-profile-waiting\]\) ~ \* \{[^}]*visibility: hidden;[^}]*animation: reveal 0s 3s forwards/,
    );
    expect(css).toMatch(/@keyframes reveal \{\s*to \{[^}]*visibility: visible/);
  });

  it('does not draw the footer either while a panel waits: an address of a section may scroll to it', () => {
    expect(css).toMatch(/:global\(main:has\(\[data-profile-waiting\]\) ~ footer\) \{\s*visibility: hidden/);
  });

  it('prints everything, also while a panel waits', () => {
    expect(css).toMatch(/@media screen \{\s*\.anchor:has\(/);
    expect(css.match(/visibility: hidden/g)).toHaveLength(2);
  });

  it('keeps the footer under the window, so it does not come up where a panel ends short', () => {
    expect(css).toMatch(/\.learner \{[^}]*min-block-size: 100vh/);
  });
});
