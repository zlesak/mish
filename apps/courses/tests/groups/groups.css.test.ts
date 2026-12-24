import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the detail of a group on a phone', () => {
  it('#727: a long login of a member wraps, the card itself breaks no word', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/groups/groups.module.css'), 'utf8');
    expect(css).toMatch(/\.login \{[^}]*overflow-wrap: break-word/);
    expect(css).not.toMatch(/\.card \{[^}]*overflow-wrap/);
  });
});

describe('#665: a new code on paper and in forced colours', () => {
  const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src', file), 'utf8');

  it('prints black on white, also from the dark theme', () => {
    const print = read('groups/groups.module.css').split('@media print')[1]!;
    expect(print).toMatch(/color-scheme: light/);
    expect(print).toMatch(/:has\(\.issued\) \* \{[^}]*color: CanvasText;[^}]*background: Canvas;/);
  });

  it('a link that looks like a button keeps an edge in forced colours', () => {
    const forced = read('common/links.module.css').split('@media (forced-colors: active)')[1];
    expect(forced).toMatch(/\.primaryLink \{[^}]*border: var\(--mish-border-width\) solid transparent/);
  });
});

describe('#665: the field for a code', () => {
  it('shows a whole code also with a larger text on a phone', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/groups/groups.module.css'), 'utf8');
    expect(css).toMatch(/\.codeField \{[^}]*container-type: inline-size/);
    expect(css).toMatch(/\.codeField input \{[^}]*font-size: min\(var\(--mish-text-h1-size\), 12\.5cqi\)/);
  });
});
