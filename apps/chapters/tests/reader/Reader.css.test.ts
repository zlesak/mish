import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WIDE_QUERY } from '../../src/reader/useFloatingNav';

// jsdom has no layout: the layout rules of #247/#249/#255 are checked in the stylesheets.
const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src/reader', file), 'utf8');
const reader = read('Reader.module.css');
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
  it('#901: the replacement of full screen rises with its column above the header and the bars', () => {
    expect(reader).toContain(".columns .model:has([data-fullscreen='fallback']) {\n  z-index: var(--mish-z-overlay);");
  });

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

  it('#247, #613: text left and the scene right, sticky, from the width useFloatingNav calls wide (64rem)', () => {
    expect(WIDE_QUERY).toBe('(width >= 64rem)');
    const wide = reader.slice(reader.indexOf(`@media ${WIDE_QUERY}`));
    expect(declarations(wide, '.columns:not([data-plain])')['grid-template-columns']).toBe(
      'var(--side-panel, minmax(min(26rem, 50%), 5fr)) 0 minmax(0, 7fr)',
    );
    expect(declarations(wide, '.columns:not([data-plain]) .model')['position']).toBe('sticky');
  });

  it('#613: narrower, the scene sticks at the top in a window tall enough, 40 % of its height', () => {
    const narrow = reader.slice(reader.indexOf('@media (width < 64rem) and (height >= 35rem) {\n  .columns:not'));
    const model = declarations(narrow, '.columns:not([data-plain], [data-collapsed], [data-enlarged]) .model');
    // The enlarged scene keeps the window's height (same specificity, later in the file): the 40 % are not for it.
    expect(narrow).not.toContain('.columns:not([data-plain], [data-collapsed]) .model {');
    expect(model['position']).toBe('sticky');
    expect(model['inset-block-start']).toBe('var(--mish-header-offset, 0)');
    // At least that height, never exactly: what the viewer needs under the model is not cut off.
    expect(model['min-block-size']).toBe('var(--mish-scene-height-narrow, 40svh)');
    expect(model['block-size']).toBeUndefined();
    expect(model['z-index']).toBe('var(--mish-z-header)');
    const loose = declarations(
      narrow,
      '.columns:not([data-plain], [data-collapsed], [data-enlarged])[data-loose] .model',
    );
    expect(loose['position']).toBe('relative');
    const phone = reader.slice(reader.indexOf('@media (width < 40rem) and (height >= 30rem)'));
    expect(phone).toContain('min-block-size: max(var(--mish-scene-height-narrow, 40svh), 19.75rem);');
    // Nothing else takes the stickiness away: a scene too tall for it (first), and the low window.
    const relative = [...reader.matchAll(/@media ([^{]+)\{[^@]*?\.model \{\s*position: relative;/g)].map((m) =>
      m[1]!.trim(),
    );
    expect(relative).toEqual(['(width < 64rem) and (height >= 35rem)', '(width < 40rem) and (height < 35rem)']);
  });

  it('#613: narrower, the box of a notice keeps the height held for a model, the notice in its middle', () => {
    const narrow = reader.slice(reader.indexOf('/* A notice stands for the model'));
    const tall = narrow.slice(narrow.indexOf('@media (width < 64rem) and (height >= 35rem)'));
    const model = declarations(tall, '.columns:not([data-plain])[data-notice] .model');
    // At least that height, never exactly: at 200 % text the notice is not cut.
    expect(model['min-block-size']).toBe('var(--mish-scene-height-narrow, 40svh)');
    expect(model['block-size']).toBeUndefined();
    expect(declarations(tall, '.columns:not([data-plain])[data-notice] .sceneBody')['justify-content']).toBe('center');
  });

  it('#825: an enlarged model in a low window takes the window', () => {
    const low = reader.slice(reader.indexOf('@media (width >= 40rem) and (width < 64rem) and (height < 30rem)'));
    expect(declarations(low, '.columns[data-enlarged]')['--mish-stage-low']).toBe('calc(100svh - 4.5rem)');
  });

  it('#613: on paper the model is not stuck and the text comes first', () => {
    const print = reader.slice(reader.lastIndexOf('@media print'));
    expect(declarations(print, '.columns .textColumn')['grid-row']).toBe('1');
    // An enlarged model hides the text on screen only.
    expect(declarations(print, '.columns[data-enlarged] .textColumn')['display']).toBe('flex');
  });

  it('#613: only the head of the scene takes the colour of the stage; the viewer keeps its own, in full screen too', () => {
    expect(declarations(reader, '.columns:not([data-plain]) .model')['color']).toBeUndefined();
    expect(declarations(reader, '.columns:not([data-plain]) .sceneBar')['color']).toBe('var(--mish-color-on-stage)');
  });

  it('#613: on a phone "Sbalit model" makes room for what the viewer says instead of the model', () => {
    const phone = reader.slice(reader.indexOf('/* A phone: the scene is the window'));
    const said = ['error', 'unavailable', 'cancelled', 'lost'].map((s) => `[data-viewer-state='${s}']`);
    const rule = phone.slice(phone.indexOf('.model:has('));
    for (const state of said) expect(rule.slice(0, rule.indexOf('{'))).toContain(state);
    expect(rule.slice(rule.indexOf('{'), rule.indexOf('}'))).toContain('position: static');
  });

  it('#613: narrower, the stuck scene leaves before the bar at the end of the text reaches it', () => {
    const narrow = reader.slice(reader.indexOf('@media (width < 64rem) and (height >= 35rem) {\n  .columns:not'));
    const stuck = '.columns:not([data-plain], [data-collapsed], [data-enlarged], [data-loose])';
    expect(declarations(narrow, `${stuck} .model`)['margin-block-end']).toBe('var(--reader-end)');
    expect(declarations(narrow, `${stuck} .textColumn`)['margin-block-start']).toBe('calc(-1 * var(--reader-end))');
    // An opened panel makes the scene tall: the bar rests in its place meanwhile.
    expect(
      declarations(
        narrow,
        `.columns:has(.sceneBody button[aria-expanded='true']:not([data-toggletip] button)) .nextPrev[data-floating]`,
      )['position'],
    ).toBe('static');
  });

  it('#613: on paper there is no scene, only the name of the model', () => {
    const print = reader.slice(reader.lastIndexOf('@media print'));
    expect(declarations(print, '.columns .sceneBar button,\n  .columns .sceneBody')['display']).toBe('none');
    // Each rule is as specific as the one of the screen it takes back, so that the later one wins.
    const model = declarations(
      print,
      '.columns:not([data-plain]) .model,\n  .columns[data-enlarged] .model,\n  .columns:not([data-plain])[data-notice] .model',
    );
    expect(model).toMatchObject({
      position: 'static',
      'min-block-size': '0',
      'block-size': 'auto',
      'margin-block-end': '0',
      background: 'none',
    });
    expect(declarations(print, '.columns:not([data-plain]) .textColumn')['margin-block-start']).toBe('0');
    expect(declarations(print, '.columns:not([data-plain]) .sceneBar')['color']).toBe('inherit');
    // A phone lays the bar on the stage; on paper it stands in its place.
    expect(declarations(print, '.columns:not([data-plain]) .sceneBar')['position']).toBe('static');
    // A phone's rule hides the name; narrow paper shows it, a long one whole.
    expect(declarations(print, '.columns:not([data-plain]) .modelTitle')).toMatchObject({
      position: 'static',
      'inline-size': 'auto',
      'block-size': 'auto',
      overflow: 'visible',
      'clip-path': 'none',
      'white-space': 'normal',
    });
  });

  it('#825: on paper no controls: progress, "Obsah kapitoly", the step links and what belongs to the chapter', () => {
    const print = reader.slice(reader.lastIndexOf('@media print'));
    const hidden = '.progressBar,\n  .columns .nextPrev,\n  .after,\n  .heading a,\n  .heading button';
    expect(declarations(print, hidden)['display']).toBe('none');
  });

  it('#825: in a low window the opened list of areas has room for three of them', () => {
    expect(reader).toMatch(/\(height < 30rem\) \{\s*\.columns \{\s*--mish-stage-list: min\(30rem, 150svh\);/);
  });

  it('#875: on a short phone, where the scene does not stick, it is taller and leaves the model more', () => {
    expect(reader.replace(/\s+/g, ' ')).toContain(
      '.columns:not([data-plain], [data-collapsed], [data-enlarged], [data-notice])[data-loose] .model { min-block-size: 22rem; }',
    );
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
});

describe('room for reading on a phone (#999)', () => {
  const stuck = reader.slice(reader.indexOf('@media (width < 64rem) and (height >= 35rem) {\n  .columns:not'));

  it('the smaller scene keeps the room of the whole one, so no line moves', () => {
    const compact = declarations(
      stuck,
      ".columns[data-compact]:not([data-plain], [data-collapsed], [data-enlarged], [data-notice])\n    .model:not(:has(.sceneBody button[aria-expanded='true']:not([data-toggletip] button)))",
    );
    expect(compact['block-size']).toBe('var(--reader-compact)');
    expect(compact['margin-block-end']).toBe('calc(var(--reader-end) + var(--reader-full) - var(--reader-compact))');
    expect(reader).toContain('--reader-compact: max(30svh, 12.5rem);');
  });

  it('the "?" of the scene is no opened panel: it changes nothing of the layout, so it stays under the pointer', () => {
    const opened = reader.split("button[aria-expanded='true']").slice(1);
    expect(opened.length).toBeGreaterThan(0);
    for (const after of opened) expect(after.startsWith(':not([data-toggletip] button)')).toBe(true);
  });

  it('nothing of the reader sticks in a window lower than 35rem (560 px)', () => {
    for (const block of reader.split('@media').slice(1))
      if (/position: sticky/.test(block.slice(0, block.indexOf('\n}'))) && block.startsWith(' (width < 64rem)'))
        expect(block.slice(0, block.indexOf('{'))).toContain('(height >= 35rem)');
  });

  it('a collapsed model is brought back by a named button over the whole width: the text keeps its width', () => {
    expect(reader).not.toContain('padding-inline-start: calc(2.75rem');
    const handle = declarations(
      reader.slice(reader.indexOf('@media screen and (width < 64rem) {\n  .columns[data-collapsed]')),
      '  .handle',
    );
    expect(handle['grid-area']).toBe('1 / 1');
    expect(handle['position']).toBeUndefined();
  });

  it('the bar no longer leaves by a scroll: below two columns it does not float', () => {
    expect(reader).not.toContain('data-away');
  });
});

describe('the edge between the text and the scene (#995)', () => {
  it('has a column without width, and a hidden text takes no room', () => {
    expect(reader).toContain(
      'grid-template-columns: var(--side-panel, minmax(min(26rem, 50%), 5fr)) 0 minmax(0, 7fr);',
    );
    expect(reader).toContain(
      '.columns:not([data-plain])[data-enlarged] {\n    grid-template-columns: 0 0 minmax(0, 1fr);',
    );
    expect(reader).not.toContain('.toggle');
  });

  it('takes no room of the scene for the handle', () => {
    expect(reader).not.toContain('padding-inline-start: calc(var(--mish-size-target-min)');
    expect(reader).not.toContain('padding-inline-start: var(--mish-size-target-min);');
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

  it('the scene ends above it', () => {
    expect(reader).toContain('var(--mish-scene-height, 100svh - var(--mish-cookie-bar-height, 0rem))');
  });

  it('the floating step buttons stand above it', () => {
    const selector = ':global(html[data-cookie-bar]) .nextPrev[data-floating]';
    expect(declarations(reader, selector)['inset-block-end']).toBe(`calc(var(--mish-space-4) + ${bar})`);
  });
});
