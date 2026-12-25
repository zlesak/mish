import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the viewer inside a narrow page (#727) is checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../../src/react/ModelViewer.module.css'), 'utf8');

const row = fs.readFileSync(path.join(__dirname, '../../src/react/SpecimenPanel.module.css'), 'utf8');

describe('the viewer on a phone and with large text', () => {
  it('#727: a long name of the chosen area wraps under the stage', () => {
    // #668: the name stands in the row of the selection, inside the scene.
    expect(row).toMatch(/\.rowText \{[^}]*overflow-wrap: anywhere/);
    expect(css).toMatch(/\.viewer \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  });

  it('#727: the 4:3 stage is never wider than its box', () => {
    expect(css).toMatch(/\.stage \{[^}]*inline-size: 100%;/);
  });
});

describe('the viewer filling a column of a host (#613)', () => {
  const fill = css.slice(css.indexOf(':global([data-viewer-fill])'));

  it('the stage takes the column on the stage colour, without a ratio of its own; not the fallback, not fullscreen', () => {
    expect(fill).toContain(".viewer:not([data-viewer-state='fallback'])");
    expect(fill).toMatch(/\.stage:not\(\[data-fullscreen\]\) \{[^}]*flex: 1;[^}]*aspect-ratio: auto;/);
    expect(fill).toMatch(/\.stage:not\(\[data-fullscreen\]\) \{[^}]*background: var\(--mish-color-stage\);/);
  });

  it('on a phone the rows lie below the model, which takes what they leave', () => {
    expect(fill).toContain("'stack stack' minmax(8rem, 1fr)");
    // The canvas adds nothing to the height of a column that grows with the rows.
    expect(fill).toMatch(/> \.canvasHost \{\s*contain: size;/);
    expect(fill).toContain("'panel appearance' auto");
    // What the model loads with fits in the 8rem held for it, so the column does not grow meanwhile.
    expect(fill).toMatch(
      /> \.progress \{\s*margin-block: var\(--mish-space-1\);\s*padding-block: var\(--mish-space-2\);/,
    );
    // The row of the selection has its room from the start, two lines of a name and its texture, also under a panel.
    expect(fill).toContain("'row row' minmax(4.75rem, auto)");
    expect(fill).toContain('grid-template-rows: minmax(min(12rem, 30svh), 1fr) minmax(4.75rem, auto);');
  });

  it('the colours for the stage stay out of full screen, which has its own background', () => {
    expect(fill).toContain('.stage:not([data-fullscreen]) .canvas:focus-visible');
    expect(fill).toContain('.viewer > :is(.hint, .correctNote)');
    // The viewer and its full-screen root hand no colour down: the full screen would inherit it.
    expect(fill).not.toMatch(/\.fullscreenRoot:not\(\[data-fullscreen\]\)\) \{[^}]*\bcolor:/);
    expect(fill).not.toContain(':global([data-viewer-fill]) .canvas:focus-visible');
    expect(fill).not.toContain(':global([data-viewer-fill]) :is(.hint, .correctNote)');
  });
});

describe('the tooltip of "Vzhled" with nothing above it in the rail', () => {
  // A quiz or a model without areas: above the button the stage would clip it. On a phone the rail lies under the
  // model, where above is inside the stage.
  it('goes below the button on a wide screen', () => {
    expect(css).toMatch(
      /@media \(width >= 40rem\) \{\s*\.rail > \.appearanceDock:first-child \.tooltip \{\s*inset-block: calc\(100% \+ var\(--mish-space-1\)\) auto;\s*\}/,
    );
  });
});

describe('the host’s content in full screen (#613)', () => {
  it('has a column of its own beside the stage, a row under it in an upright window, and scrolls by itself', () => {
    expect(css).toMatch(
      /:has\(> \.fullscreenContent\) \{[^}]*grid-template-columns: minmax\(0, 1fr\) minmax\(0, min\(22rem, 40%\)\);/,
    );
    expect(css).toMatch(/\.fullscreenContent \{[^}]*overflow: auto;/);
    const upright = css.slice(css.indexOf('@media (orientation: portrait)'));
    expect(upright).toMatch(
      /:has\(> \.fullscreenContent\) \{[^}]*grid-template-rows: auto minmax\(0, 1fr\) fit-content\(40%\);/,
    );
  });
});

describe('the stage and a layout engine that asks it for its size (#613)', () => {
  // Chromium 159.0.8154.6 left every child of a size container without a box after a change inside it (a pick, then the
  // next question on the same model): an empty scene for good. Nothing asks the stage for its width.
  it('contains its inline size without being a query container', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    const stage = /\n\.stage \{[^}]*\}/.exec(css)![0];
    expect(stage).toMatch(/\bcontain: inline-size;/);
    expect(css).not.toMatch(/container(-type|-name)?:\s|@container/);
  });
});
