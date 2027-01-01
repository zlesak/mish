import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the chapter editor on a phone', () => {
  it('#727: a long name of a model or a subchapter wraps, the page itself breaks no word', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/editor/Editor.module.css'), 'utf8');
    // The model's name stands on the shared control of a model (#994).
    const control = fs.readFileSync(
      path.join(__dirname, '../../../../packages/remote-kit/src/ModelControl.module.css'),
      'utf8',
    );
    expect(control).toMatch(/\.text \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.rowTitle \{[^}]*overflow-wrap: break-word/);
    expect(css).not.toMatch(/\.preview \{[^}]*overflow-wrap/);
  });

  it('#727: the selects of the area dialog stay inside it, the preview wraps the subchapter as the reader does', () => {
    const src = (file: string) => fs.readFileSync(path.join(__dirname, '../../src/editor', file), 'utf8');
    expect(src('Editor.module.css')).toMatch(/\.selectField \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
    // The preview draws the reader's own text column (ReaderText).
    expect(src('StudentPreview.tsx')).toContain('<ReaderText');
    expect(src('../reader/ReaderText.tsx')).toContain('<span className={styles.current}>{step.title}</span>');
  });

  it('#727: a table breaks only a word longer than the editor is wide', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/editor/content/editor.css'), 'utf8');
    expect(css).toMatch(/\.ProseMirror table \{[^}]*overflow-wrap: break-word/);
    expect(css).toMatch(/\.tableWrapper \{[^}]*overflow-x: auto/);
    expect(css).not.toMatch(/\.ProseMirror \{[^}]*overflow-x/);
    expect(css).toMatch(/th p \{[^}]*max-inline-size: calc\(100cqi/);
  });

  it('#875: in a low window a notice that takes the focus leaves room for the buttons under it', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/editor/Editor.module.css'), 'utf8');
    expect(css.replace(/\s+/g, ' ')).toContain(
      '@media (height < 30rem) { .blocked { max-block-size: max(6rem, 100svh - 12rem); overflow: auto; /* Scrolled to with the focus, the buttons come with it. */ scroll-margin-block-end: 6rem; } }',
    );
  });
});

// jsdom has no layout: where the toolbar stays is in the stylesheet (#865).
describe('the toolbar of a long chapter', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/editor/content/editor.css'), 'utf8');
  const tall = css.split('@media screen and (height >= 30rem) {')[1]?.split('\n}\n')[0] ?? '';

  it('sticks under the header in a window tall enough, inside a frame that lets it', () => {
    expect(tall).toMatch(
      /\.mish-editor-bar \{\s*position: sticky;\s*inset-block-start: max\(var\(--mish-header-offset, 0rem\)/,
    );
    // An item of a grid cannot leave its row, so the row would never stick.
    expect(css).toMatch(/\.mish-editor-frame \{\s*display: flex;\s*flex-direction: column;/);
  });

  it('keeps what is scrolled to below it, and its own buttons do not move the page', () => {
    expect(tall).toMatch(
      /:root:has\(\.mish-editor-bar\) \{\s*scroll-padding-block-start: var\(--mish-sticky-tools-height/,
    );
    // #917: with the margin of its own the page moved where the row stands low in the window, above the save bar.
    expect(tall).toMatch(
      /html:root:has\(\.mish-editor-toolbar :focus\) \{\s*scroll-padding-block: var\(--mish-header-offset, 0\)\s+calc\(var\(--mish-cookie-bar-height, 0rem\) \+ var\(--mish-save-bar-height, 0rem\)\);/,
    );
    expect(css).not.toContain('scroll-margin');
  });

  it('is scrolled sideways where even the shortest row is too wide', () => {
    expect(css).toMatch(/\.mish-editor-toolbar \{[^}]*overflow: auto hidden;/);
  });
});
