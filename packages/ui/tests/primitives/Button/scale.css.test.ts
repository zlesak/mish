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
