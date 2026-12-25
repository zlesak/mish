import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the result of an attempt on a phone', () => {
  it('#727: a long name of the chapter wraps', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/Player.module.css'), 'utf8');
    expect(css).toMatch(/\.params dd \{[^}]*overflow-wrap: break-word/);
  });

  it('ASM-071: a long name of the correct area wraps', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/Player.module.css'), 'utf8');
    expect(css).toMatch(/\.answerLine dd \{[^}]*overflow-wrap: anywhere/);
  });
});

describe('the bar of an attempt, narrow (#613)', () => {
  it('wraps by the size of its text: with large text the numbers and the name have their own lines', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/Player.module.css'), 'utf8');
    const narrow = css.slice(css.indexOf('/* Narrow, the bar wraps'));
    expect(narrow).toMatch(/\.barName \{[^}]*flex: 1 1 9rem;/);
    expect(narrow).toMatch(/\.barNumbers \{[^}]*flex: 1 1 10rem;/);
    expect(narrow).toMatch(/\.barNumbers:last-child \{[^}]*flex-basis: 100%;/);
  });
});

describe('the model of a result, narrow (#613)', () => {
  it('grows for the viewer’s own notes, which with large text would cover its buttons', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/player/AttemptColumns.module.css'), 'utf8');
    expect(css).toMatch(/\[data-scene-slot\]:has\(\[data-viewer-state\] > p\) \{\s*block-size: auto;/);
  });
});
