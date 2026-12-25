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
