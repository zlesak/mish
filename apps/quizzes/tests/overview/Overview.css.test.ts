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
  it('keeps the words of the first column whole: it wraps between them and has a width to do it in', () => {
    // `anywhere` lets the column shrink to single letters; `break-word` only breaks a word wider than it.
    expect(rule('.table tbody th')).toContain('overflow-wrap: break-word');
    expect(rule('.table tbody th')).not.toContain('anywhere');
    expect(css).toMatch(/@media \(width <= 40rem\)[^@]*min-inline-size: 9rem/);
  });

  it('wraps a caption to the box that is seen, not to the table that scrolls in it', () => {
    expect(rule('.tableBox')).toContain('container-type: inline-size');
    expect(rule('.caption')).toContain('max-inline-size: 100cqi');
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
