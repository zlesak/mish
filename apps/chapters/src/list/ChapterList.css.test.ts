import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the listing's layout rules are checked in the stylesheet. Comments are stripped first, so a
// rule inserted inside a selector list (`.a, /* … */ .b { … }`) is read the way the browser reads it.
const css = fs.readFileSync(path.join(__dirname, 'ChapterList.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors!.split(',').map((s) => s.trim()),
  declarations: Object.fromEntries(
    body!
      .split(';')
      .map((d) => d.split(':').map((x) => x.trim()))
      .filter((p): p is [string, string] => p.length >= 2 && p[0] !== ''),
  ),
}));
const rulesOf = (selector: string) => rules.filter((r) => r.selectors.includes(selector));

describe('chapters listing styles (#391)', () => {
  it('the content-search count stays in the flow with the hint style', () => {
    expect(rulesOf('.searchCount').map((r) => r.selectors)).toEqual([['.searchCount', '.searchHint']]);
    for (const selector of ['.searchCount', '.searchHint'])
      for (const rule of rulesOf(selector)) expect(rule.declarations, selector).not.toHaveProperty('position');
  });

  it('#409: the "shortened" notice region is @mish/ui SearchNotice (its stylesheet test keeps it out of the flow only while empty), not a local copy', () => {
    expect(rules.some((r) => r.selectors.some((s) => s.startsWith('.searchNotice')))).toBe(false);
  });
});
