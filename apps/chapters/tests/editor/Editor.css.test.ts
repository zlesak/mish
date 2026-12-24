import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the chapter editor on a phone', () => {
  it('#727: a long name of a model or a subchapter wraps, the page itself breaks no word', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/editor/Editor.module.css'), 'utf8');
    expect(css).toMatch(/\.itemName \{[^}]*overflow-wrap: break-word/);
    expect(css).toMatch(/\.rowTitle \{[^}]*overflow-wrap: break-word/);
    expect(css).not.toMatch(/\.preview \{[^}]*overflow-wrap/);
  });

  it('#727: a table breaks only a word longer than the editor is wide', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/editor/content/editor.css'), 'utf8');
    expect(css).toMatch(/\.ProseMirror table \{[^}]*overflow-wrap: break-word/);
    expect(css).toMatch(/th p \{[^}]*max-inline-size: calc\(100cqi/);
  });
});
