import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WIDE_QUERY } from '../../src/reader/useFloatingNav';

// jsdom has no layout: the layout rules of #247/#249/#255 are checked in the stylesheets.
const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src/reader', file), 'utf8');
const reader = read('Reader.module.css');
const editor = read('../editor/Editor.module.css');
const declarations = (css: string, selector: string): Record<string, string> => {
  const start = css.indexOf(`${selector} {`);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf('{', start) + 1, css.indexOf('}', start));
  return Object.fromEntries(
    body
      .split(';')
      .map((d) =>
        d
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .split(':')
          .map((x) => x.trim()),
      )
      .filter((p): p is [string, string] => p.length >= 2 && p[0] !== ''),
  );
};

describe('reader layout', () => {
  it('a long query without a space wraps in the status of the search', () => {
    expect(declarations(reader, '.searchStatus p')['overflow-wrap']).toBe('anywhere');
  });

  it('#249 CLS: floating changes nothing of the bar’s box (only position, offset, layer and paint)', () => {
    const floating = Object.keys(declarations(reader, '.nextPrev[data-floating]'));
    expect(floating.sort()).toEqual([
      'background',
      'border-color',
      'box-shadow',
      'inset-block-end',
      'position',
      'z-index',
    ]);
    const base = declarations(reader, '.nextPrev');
    expect(base['padding']).toBeDefined();
    expect(base['border']).toMatch(/transparent$/);
    expect(floating).toContain('position');
    expect(declarations(reader, '.nextPrev[data-floating]')['position']).toBe('sticky');
  });

  it('#255: previous and next are two equal columns on every width, "Další" in the second', () => {
    expect(declarations(reader, '.nextPrev')['grid-template-columns']).toBe('repeat(2, minmax(0, 1fr))');
    expect(declarations(reader, '.next')['grid-column']).toBe('2');
    expect(reader).not.toMatch(/\.nextPrev\s*\{[^}]*flex-wrap/);
  });

  it('#720: a phone shows the short "Předchozí / Další", never cut; the long label stays for screen readers', () => {
    const at = reader.indexOf('@media (width < 40rem)');
    const [wide, phone] = [reader.slice(0, at), reader.slice(at)];
    expect(declarations(wide, '.navShort')['display']).toBe('none');
    expect(declarations(phone, '.navShort')['display']).toBe('inline');
    expect(declarations(phone, '.navLong')['clip-path']).toBe('inset(50%)');
    expect(phone).not.toMatch(/\.navLong \{[^}]*display: none/);
    expect(declarations(phone, '.nextPrev b')['text-overflow']).toBe('ellipsis');
    expect(phone).not.toMatch(/\.nextPrev small/);
  });

  it('#247: two columns (text at reading width, model sticky) from the width useFloatingNav calls wide', () => {
    const media = WIDE_QUERY.slice(1, -1);
    const at = reader.indexOf(`@media (${media})`);
    expect(at, WIDE_QUERY).toBeGreaterThan(0);
    const wide = reader.slice(at);
    expect(declarations(wide, '.body')['grid-template-columns']).toBe(
      'minmax(0, var(--mish-size-measure)) minmax(min(18rem, 40%), 1fr)',
    );
    expect(declarations(wide, '.model')['position']).toBe('sticky');
  });

  it('#727: on paper the text takes the whole width, for a table of many columns', () => {
    expect(reader).toMatch(/@media print \{\s*\.article \{\s*max-inline-size: none;/);
  });

  it('#727: the name of the current subchapter wraps when it is one long word', () => {
    expect(declarations(reader, '.current')['overflow-wrap']).toBe('break-word');
    expect(declarations(reader, '.position')['overflow-wrap']).toBeUndefined();
  });

  it('#392: nothing is reordered by CSS (order): the bar comes after the model in the DOM, not only on screen', () => {
    expect(reader).not.toMatch(/(^|[;{\s])order\s*:/);
  });

  it('#247: the editor’s sticky action bar is above what scrolls under it', () => {
    const bar = declarations(editor, '.actionBar');
    expect(bar['position']).toBe('sticky');
    expect(bar['z-index']).toBe('var(--mish-z-header)');
  });
});

describe('search highlight colours (#387)', () => {
  // axe cannot see a ::highlight: the rules must use the token pairs packages/tokens/tests/highlight.test.ts proves
  // (text 4.5:1, occurrence 3:1 against the page, current 3:1 against the others) in both modes.
  it('the other occurrences: highlight with on-highlight text', () => {
    const all = declarations(reader, '::highlight(mish-chapter-search)');
    expect(all['background-color']).toBe('var(--mish-color-highlight)');
    expect(all['color']).toBe('var(--mish-color-on-highlight)');
  });

  it('the current occurrence: its own pair, and underlined, so colour is not the only cue', () => {
    const current = declarations(reader, '::highlight(mish-chapter-search-current)');
    expect(current['background-color']).toBe('var(--mish-color-highlight-current)');
    expect(current['color']).toBe('var(--mish-color-on-highlight-current)');
    expect(current['text-decoration']).toMatch(/^underline\b/);
  });
});

describe('above the cookie strip (#661)', () => {
  const bar = 'var(--mish-cookie-bar-height, 0rem)';

  it('the floating model is no taller than what the strip leaves', () => {
    expect(reader).toContain(`max-block-size: calc(100dvh - 2 * var(--mish-space-4) - ${bar});`);
  });

  it('the floating step buttons stand above it', () => {
    const selector = ':global(html[data-cookie-bar]) .nextPrev[data-floating]';
    expect(declarations(reader, selector)['inset-block-end']).toBe(`calc(var(--mish-space-4) + ${bar})`);
  });
});
