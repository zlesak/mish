import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the overview's rules for a narrow screen are checked in the stylesheet (comments stripped).
const css = fs
  .readFileSync(path.join(__dirname, '../../src/overview/Overview.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
/** The declarations of the rule with exactly this selector. */
const rule = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(',').some((s) => s.trim() === selector))
    .map(([, , body]) => body!)
    .join(';');

describe('the results tables at 320 px (#681)', () => {
  it('gives the first column a width for whole words, and a long unbroken answer does not widen the table', () => {
    // Without the width `anywhere` lets the column shrink to single letters; `break-word` would let the answer widen it.
    expect(rule('.table tbody th')).toContain('overflow-wrap: anywhere');
    expect(css).toMatch(/@container \(width < 48rem\)[^@]*min-inline-size: 9rem/);
  });

  it('wraps a caption to the box that is seen, not to the table that scrolls in it', () => {
    expect(rule('.tableBox')).toContain('container-type: inline-size');
    expect(rule('.caption')).toContain('max-inline-size: 100cqi');
  });

  it('keeps the opened details of a question in the box that is seen, wherever the table is scrolled', () => {
    // The details button is in the last column: the details span the whole table and would start out of sight.
    expect(rule('.detailGrid')).toContain('position: sticky');
    expect(rule('.detailGrid')).toContain('max-inline-size: calc(100cqi');
    // Their headings are inside the outer body too and must not take the width of its first column.
    expect(rule('.detail .table thead th')).toContain('min-inline-size: 0');
    // `anywhere` of the outer body is inherited: a heading of one word would break letter by letter.
    expect(rule('.detail .table thead th')).toContain('overflow-wrap: normal');
    // Narrower than in the outer table: beside the longest number the nested table still fits at 320 px.
    expect(rule('.detail .table tbody th')).toContain('min-inline-size: 8rem');
  });

  it('#727: a column of the numbers and of the details is never wider than its box at 200 % text', () => {
    expect(rule('.summary')).toContain('minmax(min(100%, 10rem), 1fr)');
    expect(rule('.detailGrid')).toContain('minmax(min(100%, 16rem), 1fr)');
  });

  it('#727: the breadcrumb with a long name of the quiz wraps', () => {
    expect(rule('.crumbs a')).toContain('overflow-wrap: break-word');
  });

  it('every table of the overview is in such a box', () => {
    for (const file of ['QuizOverviewPage', 'QuestionQuality', 'StudyImpact']) {
      const source = fs.readFileSync(path.join(__dirname, `../../src/overview/${file}.tsx`), 'utf8');
      const boxes = source.match(/<ScrollRegion\b[^>]*>/g) ?? [];
      expect(boxes.length).toBeGreaterThan(0);
      for (const box of boxes) expect(box).toContain('className={styles.tableBox}');
    }
  });
});
