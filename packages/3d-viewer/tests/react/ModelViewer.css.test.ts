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

describe('the tooltip of "Vzhled" with nothing above it in the rail', () => {
  // A quiz or a model without areas: above the button the stage would clip it. On a phone the rail lies under the
  // model, where above is inside the stage.
  it('goes below the button on a wide screen', () => {
    expect(css).toMatch(
      /@media \(width >= 40rem\) \{\s*\.rail > \.appearanceDock:first-child \.tooltip \{\s*inset-block: calc\(100% \+ var\(--mish-space-1\)\) auto;\s*\}/,
    );
  });
});
