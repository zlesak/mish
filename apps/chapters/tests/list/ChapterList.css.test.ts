import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: the listing's layout rules are checked in the stylesheet. Comments are stripped first, so a
// rule inserted inside a selector list (`.a, /* … */ .b { … }`) is read the way the browser reads it.
const css = fs
  .readFileSync(path.join(__dirname, '../../src/list/ChapterList.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selectors, body]) => ({
  selectors: selectors!.split(',').map((s) => s.trim()),
  declarations: Object.fromEntries(
    body!
      .split(';')
      .map((d) => d.split(':').map((x) => x.trim()))
      .filter((p): p is [string, string] => p.length >= 2 && p[0] !== ''),
  ),
}));

describe('chapters listing styles (#391, #462)', () => {
  it('#462: no rules of the removed content search (its switch, hint and results) are left behind', () => {
    const left = rules.flatMap((r) => r.selectors).filter((s) => /^\.(search|visuallyHidden)/u.test(s));
    expect(left).toEqual([]);
  });

  it('#409: the "shortened" notice region is @mish/ui SearchNotice (its stylesheet test keeps it out of the flow only while empty), not a local copy', () => {
    expect(rules.some((r) => r.selectors.some((s) => s.startsWith('.searchNotice')))).toBe(false);
  });
});

describe('the listing of chapters on a phone', () => {
  it('#727: a long name of the author wraps', () => {
    const dd = rules.filter((r) => r.selectors.includes('.meta dd'));
    expect(dd.some((r) => r.declarations['overflow-wrap'] === 'break-word')).toBe(true);
  });
});
