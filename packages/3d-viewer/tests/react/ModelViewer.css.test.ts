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
    // #1001: the colour is the stage's own, the same in every layout: none sets another.
    expect(css).toMatch(/\n\.stage \{[^}]*background: var\(--mish-color-stage\);/);
    expect(fill).not.toMatch(/\.stage:not\(\[data-fullscreen\]\) \{[^}]*background:/);
  });

  it('on a phone the rows lie below the model, which takes what they leave', () => {
    expect(fill).toContain('grid-template-rows: minmax(8rem, 1fr) auto;');
    // The canvas adds nothing to the height of a column that grows with the rows.
    expect(fill).toMatch(/> \.canvasHost \{\s*contain: size;/);
    // What the model loads with fits in the 8rem held for it, so the column does not grow meanwhile.
    expect(fill).toMatch(
      /> \.progress \{\s*margin-block: var\(--mish-space-1\);\s*padding-block: var\(--mish-space-2\);/,
    );
    expect(fill).toContain('grid-template-rows: minmax(min(12rem, 30svh), 1fr) auto;');
  });

  it('#999: on a phone no room is kept for a selection that is not there, and one that comes moves nothing', () => {
    expect(css).not.toContain('[data-selection-row][data-empty])::before');
    const over = css.slice(css.indexOf('@media (width < 30rem), (width < 40rem) and (height >= 30rem)'));
    // Out of the flow, over the bottom of the model.
    expect(over.slice(0, over.indexOf('\n}'))).toMatch(
      /\.dock \[data-selection-row\]:not\(\[data-empty\]\) \{\s*position: absolute;[^}]*translate: 0 calc\(-100%/,
    );
  });

  it('#825: a low window below two columns (a phone turned): the stage leaves room for the text under it', () => {
    const low = css.slice(css.indexOf('@media (width >= 40rem) and (width < 64rem) and (height < 30rem)'));
    const rule = low.slice(0, low.indexOf('\n}'));
    // Lower than the window less the header and a bar above it; never its 20rem or 4:3, which are higher than it.
    expect(rule).toMatch(
      /\.stage:not\(\[data-fullscreen\]\) \{\s*aspect-ratio: auto;\s*min-block-size: 0;\s*block-size: var\(--mish-stage-low, max\(100svh - 11rem, 13rem\)\);/,
    );
    // An opened panel is taller, and still leaves a strip under the header (the model detail opens one by itself).
    expect(rule).toMatch(
      /:has\(button\[aria-expanded='true'\]:not\(\[data-toggletip\] button\)\) \{\s*block-size: var\(--mish-stage-low, max\(100svh - 7rem, 13rem\)\);/,
    );
  });

  it('the colours for the text on the stage stay out of full screen', () => {
    expect(css).toMatch(
      /\n\.canvas:focus-visible \{\s*outline: var\(--mish-focus-width\) solid var\(--mish-color-on-stage\);/,
    );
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
  // next question on the same model): an empty scene for good. The labels ask the layer of their own for its width.
  it('contains its inline size without being a query container', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    const stage = /\n\.stage \{[^}]*\}/.exec(css)![0];
    expect(stage).toMatch(/\bcontain: inline-size;/);
    expect(stage).not.toMatch(/container(-type|-name)?:\s/);
    expect(css.match(/container(-type|-name)?:\s[^;]*;|@container/g)).toEqual(['container-type: inline-size;']);
    expect(/\n\.callouts \{[^}]*\}/.exec(css)![0]).toMatch(/container-type: inline-size;/);
  });
});

it('#825: the help, which opens on hover, is no opened panel: it does not change the height of the scene', () => {
  const expanded = css.match(/\.stage[^{]*:has\(button\[aria-expanded='true'\][^{]*\{/g) ?? [];
  expect(expanded).toHaveLength(2);
  for (const rule of expanded) expect(rule).toContain(':not([data-toggletip] button)');
});

it('#825: in a low window an opened list of areas may make the stage higher, as much as the host says', () => {
  const flat = css.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')');
  expect(flat).toContain(
    ":has([data-panel-content]:not([hidden]) [data-panel-section='areas']:not([hidden]) [role='listbox']) " +
      '{ block-size: max(var(--mish-stage-low, max(100svh - 7rem, 13rem)), var(--mish-stage-list, 0rem)); }',
  );
});

it('#843: on a small phone turned to landscape the model is beside the rows, no higher than other low windows', () => {
  const rule = css
    .slice(css.lastIndexOf('@media (width >= 30rem) and (width < 40rem) and (height < 30rem)'))
    .replace(/\s+/g, ' ');
  expect(rule).toContain("grid-template: 'stack below' auto / minmax(0, 1fr) minmax(0, 1fr);");
  expect(rule).toContain('min-block-size: max(100svh - 11rem, 13rem);');
});

it('#875: in a window narrow and low the model leaves room for the bar below it', () => {
  const rule = css.slice(css.indexOf('@media (width < 30rem) and (height < 30rem)')).replace(/\s+/g, ' ');
  expect(rule).toContain('.stage:not([data-fullscreen]) .canvas { max-block-size: max(100svh - 8rem, 8rem); }');
});

it('#875: the list of areas ends after a whole option', () => {
  expect(row).toMatch(/\.areas > \.list \{[^}]*max-block-size: calc\(5 \* var\(--mish-size-target-min\)\);/);
});

describe('#1001 the focus rings around the view cube, on the navy stage', () => {
  it('are the light ring of the stage, on the cube and on its two buttons', () => {
    expect(css).toMatch(/\.cubeSpace \{[^}]*outline: var\(--mish-focus-width\) solid var\(--mish-color-on-stage\);/);
    expect(css).toMatch(/\.cubeTool\.cubeTool:focus-visible \{\s*outline-color: var\(--mish-color-on-stage\);/);
  });
});

describe('the row of the selection in the small scene (#999)', () => {
  it('is one line with an ellipsis; a whole scene and an opened panel show the whole name', () => {
    // As one line, however the formatter breaks the long selector.
    const css = fs
      .readFileSync(path.join(__dirname, '../../src/react/SpecimenPanel.module.css'), 'utf8')
      .replace(/\s+/g, ' ')
      .replace(/:global\( /g, ':global(')
      .replace(/ \) \./g, ') .');
    const small =
      ":global([data-compact] > section:not(:has([data-viewer-fill] button[aria-expanded='true']:not([data-toggletip] button))))";
    expect(css).toContain(`${small} .row { flex-wrap: nowrap;`);
    const text = css.slice(css.indexOf(`${small} .rowText {`));
    expect(text).toMatch(/^[^}]*overflow: hidden;\s*text-overflow: ellipsis;\s*white-space: nowrap;/);
  });
});

describe('the viewer’s notes in a quiz’s box for the model (#999)', () => {
  it('are in the stage’s ink in a low window too', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/react/ModelViewer.module.css'), 'utf8');
    expect(css).toMatch(
      /\n:global\(:is\(\[data-stage\], \[data-scene-slot\]\)\) \.viewer > :is\(\.hint, \.correctNote\) \{\s*color: var\(--mish-color-on-stage\);/,
    );
  });
});

describe('the row of the selection of a question on a phone (#999)', () => {
  it('is a small chip whose words are still read; a failure is shown', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/react/SpecimenPanel.module.css'), 'utf8');
    expect(css).toMatch(
      /\[data-scene-slot\]\) \.row:not\(\[data-failed\], :has\(\.rowNote\)\) \.rowText \{[^}]*clip-path: inset\(50%\);/,
    );
    expect(css).not.toMatch(/\.rowText \{[^}]*display: none/);
  });
});
