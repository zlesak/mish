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

describe('the panels of the profile while they load (#666)', () => {
  it.each(['MyStudy', 'ProfilePage'])('%s reserves the room, so nothing under it moves on the screen', (name) => {
    const css = fs.readFileSync(path.join(__dirname, `../../src/profile/${name}.module.css`), 'utf8');
    expect(css).toMatch(/\.pending \{[^}]*min-block-size: 80vh/);
    expect(css).toMatch(/\.pendingLong \{[^}]*min-block-size: 150vh/);
  });
});
