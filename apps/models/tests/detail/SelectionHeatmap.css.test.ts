import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the rules for a phone are checked in the stylesheet (comments stripped).
const source = (file: string) => fs.readFileSync(path.join(__dirname, '../../src/detail', file), 'utf8');
const css = source('SelectionHeatmap.module.css').replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the rule with exactly this selector. */
const rule = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(',').some((s) => s.trim() === selector))
    .map(([, , body]) => body!)
    .join(';');

describe('the map of students’ choices', () => {
  it('#1001: stands on the texture in grey, so its colour is not taken for an area’s', () => {
    expect(rule('.picture')).toContain('filter: grayscale(1)');
  });
});

describe('the table of students’ choices on a phone', () => {
  it('lets the headings wrap and keeps only the numbers on one line', () => {
    expect(rule('.table td.number')).toContain('white-space: nowrap');
    expect(rule('.table .number')).not.toContain('nowrap');
  });

  it('wraps the caption to the box that is seen, not to the table that scrolls in it', () => {
    expect(rule('.tableBox')).toContain('container-type: inline-size');
    expect(rule('.caption')).toContain('max-inline-size: 100cqi');
    expect(source('SelectionHeatmap.tsx')).toMatch(/<ScrollRegion className=\{styles\.tableBox\}/);
  });
});
