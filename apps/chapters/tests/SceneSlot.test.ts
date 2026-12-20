import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// CLS (nfr.md, #88): the notice that takes the viewer's place when the model is not available (a student resuming on a
// subchapter whose model is a draft) must be as big as the slot that held its place while the models loaded; jsdom has
// no layout, so the sizes are compared in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../src/SceneSlot.module.css'), 'utf8');
const declarations = (selector: string, from = 0): Record<string, string> => {
  const start = css.indexOf(`${selector} {`, from);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries(
    body
      .split(';')
      .map((d) => d.split(':').map((x) => x.trim()))
      .filter((p): p is [string, string] => p.length === 2 && p[0] !== ''),
  );
};

describe('the box of the viewer', () => {
  it('CLS: the notice has the slot’s height and aspect ratio, wide and narrow, and the same frame width', () => {
    const slot = declarations('.slot');
    const notice = declarations('.notice');
    for (const key of ['min-block-size', 'aspect-ratio']) expect(notice[key], key).toBe(slot[key]);
    expect(notice['border']?.split(' ').slice(0, 2)).toEqual(slot['border']?.split(' ').slice(0, 2));
    const narrow = css.slice(css.indexOf('@media'));
    expect(narrow).toMatch(/\.notice,\s*\.slot\s*\{/);
  });
});
