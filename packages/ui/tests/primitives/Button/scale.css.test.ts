// The scale of controls (#994): 40 px for the main and ordinary button, 32 px for a quiet and an icon one, 44 px
// for touch; a link that looks like a button has the same rules.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const src = path.join(import.meta.dirname, '../../../src');
const read = (file: string) => readFileSync(path.join(src, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const button = read('primitives/Button/Button.module.css');
const rule = (css: string, selector: string) =>
  new RegExp(`(?:^|\\n)\\s*${selector.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')} \\{([^}]*)\\}`).exec(css)?.[1] ?? '';

describe('scale of buttons (#994)', () => {
  it('main and ordinary 40 px, quiet 32 px, an icon button a square of the quiet height', () => {
    expect(rule(button, '.button')).toContain('min-block-size: var(--mish-size-control);');
    expect(button).toMatch(/\.quiet,\s*\.icon \{\s*min-block-size: var\(--mish-size-control-quiet\);/);
    expect(button).toMatch(/\n\.icon \{\s*inline-size: var\(--mish-size-control-quiet\);\s*padding: 0;/);
  });

  it('touch anywhere makes both 44 px', () => {
    const coarse = /@media \(any-pointer: coarse\) \{\s*:root \{([^}]*)\}/.exec(read('global.css'))?.[1];
    expect(coarse).toContain('--mish-size-control: var(--mish-size-target-min);');
    expect(coarse).toContain('--mish-size-control-quiet: var(--mish-size-target-min);');
  });

  it('a link gets no underline and the same hover as a button', () => {
    expect(rule(button, '.button')).toContain('text-decoration: none;');
    for (const variant of ['primary', 'accent', 'secondary', 'quiet'])
      expect(button).toContain(`.${variant}:where(a):hover,`);
  });

  it('every button and link keeps an edge in forced colours: the border is there, only transparent', () => {
    expect(rule(button, '.button')).toContain('border: var(--mish-border-width) solid transparent;');
  });

  it('a filled button stays readable on paper', () => {
    expect(button).toMatch(/@media print \{\s*\.primary,\s*\.accent \{/);
  });

  it('the whole row of a checkbox is its label', () => {
    const label = rule(read('primitives/Checkbox/Checkbox.module.css'), '.label');
    expect(label).toContain('grid-area: 1 / 1 / auto / -1;');
    expect(label).toContain('min-block-size: var(--mish-size-control);');
  });

  it('the controls of the filter row follow the scale, the fields of its panel stay 44 px like the other fields', () => {
    const bar = read('patterns/FilterBar/FilterBar.module.css');
    expect(rule(bar, '.row .sortSelect')).toContain('min-block-size: var(--mish-size-control);');
    expect(bar).toMatch(/\.sortSelect,\s*\.select \{[^}]*min-block-size: var\(--mish-size-target-min\);/);
  });
});

describe('buttons outside Button on the same scale (#994)', () => {
  const size = 'min-block-size: var(--mish-size-control);';
  const repo = (file: string) => read(path.join('../../..', file));

  it('the question squares of an attempt and of a result, with the letters of a button', () => {
    const step = rule(repo('apps/quizzes/src/player/Player.module.css'), '.step');
    expect(step).toContain(size);
    expect(step).toContain('min-inline-size: var(--mish-size-control);');
    expect(step).toContain('font-size: var(--mish-text-label-size);');
  });

  it('the file chooser and the copying of fault details', () => {
    expect(rule(read('patterns/DropZone/DropZone.module.css'), '.button')).toContain(size);
    expect(rule(read('patterns/Page/ErrorLayout.module.css'), '.copy')).toContain(size);
  });

  it('the panel of textures keeps the height of a button, the folded view cube is one', () => {
    expect(repo('packages/3d-viewer/src/react/SpecimenPanel.module.css')).not.toMatch(
      /\.toggle\.toggle \{[^}]*min-block-size/,
    );
    expect(repo('packages/3d-viewer/src/react/ModelViewer.module.css')).toMatch(
      /\.cubeToggle\.cubeToggle \{\s*min-inline-size: var\(--mish-size-control\);\s*min-block-size: var\(--mish-size-control\);/,
    );
  });

  it('"Filtry" is quiet', () => {
    const button = rule(read('patterns/FilterBar/FilterBar.module.css'), '.panelButton');
    expect(button).toContain('min-block-size: var(--mish-size-control-quiet);');
    expect(button).toContain('background: transparent;');
  });
});
