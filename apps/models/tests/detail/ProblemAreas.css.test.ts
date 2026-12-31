import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the rules for a phone are checked in the stylesheet (comments stripped).
const source = (file: string) => fs.readFileSync(path.join(__dirname, '../../src/detail', file), 'utf8');
const css = source('ProblemAreas.module.css').replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the rule with exactly this selector. */
const rule = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(',').some((s) => s.trim() === selector))
    .map(([, , body]) => body!)
    .join(';');

describe('the table of problem areas on a phone and in a narrow panel', () => {
  it('lets the headings wrap and keeps only the numbers on one line', () => {
    expect(rule('.table td.number')).toContain('white-space: nowrap');
    expect(rule('.table .number')).not.toContain('nowrap');
  });

  it('wraps the caption to the box that is seen, not to the table that scrolls in it', () => {
    expect(rule('.tableBox')).toContain('container-type: inline-size');
    expect(rule('.caption')).toContain('max-inline-size: 100cqi');
    expect(source('ProblemAreas.tsx')).toMatch(/<ScrollRegion className=\{styles\.tableBox\}/);
  });

  it('gives the name of an area a width to read it in and leaves out the bar, which repeats the number', () => {
    expect(rule('.table tbody th')).toContain('min-inline-size: 8rem');
    expect(css).toMatch(/@container \(width <= 26rem\)[^@]*\.table \.bar \{\s*display: none/);
    // The column's heading goes with its cells.
    expect(source('ProblemAreas.tsx')).toMatch(/<th scope="col" className=\{styles\.bar\}>/);
  });
});

describe('the statistics below the two columns', () => {
  it.each(['ProblemAreas.module.css', 'SelectionHeatmap.module.css'])(
    'keep their heading and room there, and are compact only in the panel (%s)',
    (file) => {
      const [base, wide] = source(file).split('@media screen and (width >= 64rem)');
      expect(base).toContain('padding: var(--mish-space-6);');
      expect(base).toContain('font-size: var(--mish-text-h2-size);');
      expect(wide).toContain('font-size: var(--mish-text-h3-size);');
    },
  );
});
