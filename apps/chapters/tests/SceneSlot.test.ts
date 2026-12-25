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

  it('#825: in a low window the box of the code on its way is as low as the stage it holds the place for', () => {
    const at = css.indexOf('@media (width >= 40rem) and (width < 64rem) and (height < 30rem)');
    expect(at).toBeGreaterThan(0);
    expect(css.slice(at)).toMatch(
      /\[data-viewer-fill\]\) \.slot \{\s*aspect-ratio: auto;\s*min-block-size: 0;\s*block-size: max\(100svh - 11rem, min\(12rem, 60svh\)\);/,
    );
  });

  it('the wait in the box: the words stay in the middle, the reload comes under them; no skeleton', () => {
    // Rows of equal height around the words: the button does not move them when it comes.
    expect(declarations('.slot')).toMatchObject({
      display: 'grid',
      'grid-template-rows': '1fr auto 1fr',
      'justify-items': 'center',
      'text-align': 'center',
    });
    expect(declarations('.slot > *')['grid-row']).toBe('2');
    expect(declarations('.slot > button')).toMatchObject({ 'grid-row': '3', 'place-self': 'start center' });
    expect(declarations('.slot > [data-loading]')['display']).toBe('none');
    // The shell reads the words of a short wait only; here they are seen, in the one region that later says more.
    expect(declarations(".slot > [role='status']")).toMatchObject({
      position: 'static',
      'inline-size': 'auto',
      'block-size': 'auto',
      overflow: 'visible',
      'clip-path': 'none',
      'white-space': 'normal',
    });
  });
});
