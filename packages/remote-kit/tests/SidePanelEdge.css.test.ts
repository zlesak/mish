// jsdom lays nothing out: where the strip and the handle stand is checked in the stylesheet (#995).
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = fs
  .readFileSync(path.join(__dirname, '../src/SidePanelEdge.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find(([, name]) => name!.trim() === selector)?.[2] ?? '';

describe('what lies over the scene', () => {
  it('keeps the strip for dragging off the scrollbar of the panel', () => {
    expect(rule('.separator')).toContain('inset-inline-start: 0;');
  });

  it('starts the handle at the edge, and only its bulge takes the pointer', () => {
    expect(rule('.handle')).toContain('inset-inline-start: 0;');
    expect(rule('.handle')).toContain('pointer-events: none;');
    expect(rule('.bulge path')).toContain('pointer-events: visiblefill;');
  });

  it('gives a finger a wide strip and keeps the page from scrolling under a drag of the handle', () => {
    expect(css).toMatch(
      /@media \(pointer: coarse\) \{\s*\.separator \{\s*inset-inline-start: calc\(-1 \* var\(--mish-space-4\)\);\s*inline-size: var\(--mish-space-6\);/,
    );
    expect(rule('.handle')).toContain('touch-action: none;');
  });

  it('stands above a sticky scene by the layer, not by the order of painting (WebKit)', () => {
    expect(rule('.edge')).toContain('z-index: var(--mish-z-header);');
    expect(rule('.edge')).not.toContain('order:');
    for (const [file, selector] of [
      ['models/src/detail/DetailColumns.module.css', '.layout:not([data-plain]) .stage'],
      ['chapters/src/reader/Reader.module.css', '.columns:not([data-plain]) .model'],
    ] as const) {
      const sheet = fs.readFileSync(path.join(__dirname, '../../../apps', file), 'utf8');
      const wide = sheet.slice(sheet.indexOf('(width >= 64rem)'));
      expect(wide).toContain(`${selector} {\n    position: sticky;\n    z-index: var(--mish-z-scene);`);
    }
  });
});
