import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WIDE_QUERY } from '@mish/remote-kit/scene-layout';

// jsdom has no layout: the two columns, the stuck scene and the paper are checked in the stylesheet (comments stripped).
const css = fs
  .readFileSync(path.join(__dirname, '../../src/detail/DetailColumns.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
/** What stands inside the block of this at-rule. */
const media = (query: string) => {
  const from = css.indexOf(`@media ${query} {`);
  expect(from, query).toBeGreaterThanOrEqual(0);
  return css.slice(from, css.indexOf('\n}', from));
};

describe('the layout of a model detail (#613)', () => {
  it('#901: the replacement of full screen rises with its column above the header and the bars', () => {
    expect(css).toContain(".layout .stage:has([data-fullscreen='fallback']) {\n  z-index: var(--mish-z-overlay);");
  });

  it('is two columns from the width the page calls wide, 64rem itself included', () => {
    expect(WIDE_QUERY).toBe('(width >= 64rem)');
    expect(media(`screen and ${WIDE_QUERY}`)).toContain('grid-template-columns');
  });

  it('leaves the scene at least half of the window, with large text too', () => {
    // A column in rem alone would take the row: the description never gets more than half.
    expect(media(`screen and ${WIDE_QUERY}`)).toContain(
      'grid-template-columns: var(--side-panel, minmax(0, min(30rem, 50%))) 0 minmax(0, 1fr);',
    );
  });

  it('keeps the scene in sight only in a window tall enough', () => {
    expect(media('screen and (width >= 64rem) and (height >= 30rem)')).toContain('position: sticky');
    const narrow = media('screen and (width >= 40rem) and (width < 64rem) and (height >= 30rem)');
    expect(narrow).toContain('position: sticky');
    expect(narrow).toContain('[data-loose] .stage');
    expect(narrow).toContain('scroll-margin-block-start');
    // No rule outside these makes the scene (and, from 64rem, the panel) sticky.
    expect(css.match(/position: sticky/g)).toHaveLength(3);
  });

  it('keeps a tablet’s scene tall enough for the open panel with areas, in a window that leaves room for text', () => {
    const tall = media('screen and (width >= 40rem) and (width < 64rem) and (height >= 44rem)');
    expect(tall).toMatch(
      /:not\(\[data-plain\], \[data-loose\]\)\s*\.stage:has\(\[data-panel-content\]:not\(\[hidden\]\) \[data-area-search\]\) \{\s*min-block-size: min\(33rem, var\(--mish-scene-height, 100svh\)\);/,
    );
    // Nowhere else: in a lower window the panel scrolls inside and the text keeps its room.
    expect(css.replace(tall, '')).not.toContain('[data-area-search]');
  });

  it('gives a phone a model as tall as it is wide, which does not stick', () => {
    const phone = media('screen and (width < 40rem) and (height >= 30rem)');
    expect(phone).toContain('min-block-size: calc(100vw + 11.5rem)');
    expect(phone).not.toContain('sticky');
  });

  it('leaves some of the text in sight under an open panel in a lower window (#857)', () => {
    const low = media('screen and (width >= 40rem) and (width < 64rem) and (height >= 30rem) and (height < 44rem)');
    expect(low).toContain("button[aria-expanded='true']");
    expect(low).toContain('100svh - var(--mish-header-offset, 0rem) - 6.5rem');
  });

  it('#995: the panel keeps the window’s height beside the scene and scrolls on its own', () => {
    const tall = media('screen and (width >= 64rem) and (height >= 30rem)');
    expect(tall).toMatch(/\.info \{[^}]*block-size: var\(--mish-scene-height, 100svh\);\s*overflow: auto;/);
    expect(tall).toMatch(/\.info > \* \{\s*flex: none;/);
  });

  it('#995: a folded panel takes no room, and the handle covers nothing of the scene', () => {
    const wide = media(`screen and ${WIDE_QUERY}`);
    expect(wide).toMatch(/\[data-collapsed\]:not\(\[data-plain\]\) \{\s*grid-template-columns: 0 0 minmax\(0, 1fr\);/);
    expect(wide).toContain('padding-inline-start: calc(var(--mish-size-target-min) / 2);');
  });

  it('hides a collapsed column on a screen only, and leaves its h1 to be read', () => {
    const wide = media(`screen and ${WIDE_QUERY}`);
    expect(wide).toContain('.layout[data-collapsed] .head > :not(h1)');
    expect(wide).toContain('clip-path: inset(50%)');
    expect(css.replace(wide, '')).not.toContain('data-collapsed');
  });

  it('prints no scene', () => {
    expect(media('print')).toMatch(/\.layout \.stage \{\s*display: none;/);
  });

  it('shows the wait for the scene as the reader does: the words in the middle, the reload under them', () => {
    expect(css).toMatch(/\n\.slot \{[^}]*grid-template-rows: 1fr auto 1fr;[^}]*justify-items: center;/);
    // The stage makes each of its boxes a column; the wait is told apart by as much.
    expect(css).toMatch(/\.layout:not\(\[data-plain\]\) \.stage > \.slot \{\s*display: grid;\s*min-block-size: 18rem;/);
    expect(css).toMatch(/\n\.slot > \* \{\s*grid-row: 2;/);
    expect(css).toMatch(/\n\.slot > button \{[^}]*grid-row: 3;[^}]*place-self: start center;/);
    expect(css).toMatch(/\n\.slot > \[data-loading\] \{\s*display: none;/);
    expect(css).toMatch(/\n\.slot > \[role='status'\] \{[^}]*position: static;[^}]*clip-path: none;/);
  });
});

it('#825: in a low window the opened list of areas has room for three of them', () => {
  const styles = fs.readFileSync(path.join(__dirname, '../../src/detail/DetailColumns.module.css'), 'utf8');
  expect(styles).toMatch(/\(height < 30rem\) \{\s*\.layout \{\s*--mish-stage-list: min\(34\.25rem, 150svh\);/);
});

it('#875: in a low window the box of what is loading is as high as the stage to come', () => {
  const styles = fs.readFileSync(path.join(__dirname, '../../src/detail/DetailColumns.module.css'), 'utf8');
  const flat = styles.replace(/\s+/g, ' ');
  const slot = '{ .layout:not([data-plain]) .stage > .slot {';
  expect(flat).toContain(
    `(width >= 40rem) and (width < 64rem) and (height < 30rem) ${slot} flex: none; min-block-size: 0; block-size: max(100svh - 11rem, 13rem);`,
  );
  expect(flat).toContain(
    `(width >= 50rem) and (width < 64rem) and (height < 30rem) ${slot} block-size: max(100svh - 7rem, 13rem);`,
  );
  expect(flat).toContain(
    `(width >= 30rem) and (width < 40rem) and (height < 30rem) ${slot} min-block-size: max(100svh - 11rem, 13rem);`,
  );
  expect(flat).toContain(
    `(width < 30rem) and (height < 30rem) ${slot} flex: none; min-block-size: 0; block-size: calc(min(100vw, max(100svh - 8rem, 8rem)) + 3.875rem);`,
  );
  expect(flat).toContain(
    `(width >= 64rem) and (height < 30rem) ${slot} flex: none; min-block-size: 20rem; aspect-ratio: 4 / 3;`,
  );
});
