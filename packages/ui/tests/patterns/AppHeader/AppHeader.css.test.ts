import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: checked in the stylesheet.
const css = fs
  .readFileSync(path.join(__dirname, '../../../src/patterns/AppHeader/AppHeader.module.css'), 'utf8')
  .replace(/\s+/g, ' ');

it('#764: a field reached by the keyboard on a phone lands a step below the header', () => {
  // WebKit scrolls to the text in the field, which leaves the field's own edge and its focus ring that much higher.
  expect(css).toMatch(
    /:root:has\(:is\(input, textarea\):focus-visible\):not\(:has\(\.header \[data-open='true'\]\)\) \{ scroll-padding-block-start: calc\(var\(--header-row\) \+ var\(--mish-sticky-tools-height, 0rem\) \+ var\(--mish-space-4\)\); \}/,
  );
});

describe('on paper (#825)', () => {
  it.each(['AppHeader/AppHeader.module.css', 'AppFooter/AppFooter.module.css'])('%s is not printed', (file) => {
    const styles = fs.readFileSync(path.join(__dirname, '../../../src/patterns', file), 'utf8');
    const name = file.startsWith('AppHeader') ? 'header' : 'footer';
    expect(styles.slice(styles.indexOf(`.${name} {`))).toMatch(
      new RegExp(`@media print \\{\\s*\\.${name} \\{\\s*display: none;`),
    );
  });
});

// jsdom has no layout: when the header stays at the top is in the stylesheet (#854).
describe('the header at the top', () => {
  const raw = fs.readFileSync(path.join(__dirname, '../../../src/patterns/AppHeader/AppHeader.module.css'), 'utf8');
  const block = (query: string) => raw.split(`@media ${query} {`)[1]?.split('\n}\n')[0] ?? '';

  it('is sticky below 64rem in a window tall enough', () => {
    expect(block('(width < 64rem) and (height >= 30rem)')).toMatch(/\.header \{\s*position: sticky/);
  });

  it('adds what a page keeps at the top under it to what is scrolled clear (#865)', () => {
    const rows = [...raw.matchAll(/scroll-(?:padding|margin)-block-start:[^;]*--header-row[^;]*;/g)];
    expect(rows).toHaveLength(5);
    for (const [rule] of rows) expect(rule).toContain('var(--mish-sticky-tools-height, 0rem)');
  });

  it('leaves only below 48rem, and not on a page that keeps it', () => {
    expect(raw.match(/translate: 0 -100%/g)).toHaveLength(1);
    expect(block('(width < 48rem) and (height >= 30rem)')).toMatch(
      /:root:not\(:has\(\[data-header-stays\]\)\)\s+\.header\[data-away\][^{]*\{\s*translate: 0 -100%/,
    );
  });

  it('says its height to what sticks under it from 48rem to 64rem', () => {
    expect(block('(width >= 48rem) and (width < 64rem) and (height >= 30rem)')).toMatch(
      /--mish-header-offset: var\(--header-row\)/,
    );
  });
});

it('a compact phone menu leaves in the row only what is marked to stay', () => {
  expect(css).toMatch(
    /\.collapsible:has\(\.menuButton > :only-child\) \.panel:not\(\[data-open='true'\]\) \.actions > :not\(\[data-phone-keep\]\) \{ display: none; \}/,
  );
});

describe('#1060: six or more items keep the menu up to 62rem', () => {
  const block = css.split('@container (40rem <= width < 62rem) {')[1]?.split('@container')[0] ?? '';

  it.each([
    ['the row wraps', /\.collapsible\.crowded \{ flex-wrap: wrap;/],
    ['the button shows', /\.crowded \.phoneMenu \{ display: flex; \}/],
    ['the panel is closed', /\.crowded \.panel \{ display: none; \}/],
    [
      'the opened panel shows under the row',
      /\.crowded \.panel\[data-open='true'\] \{ display: flex; flex-direction: column;/,
    ],
    ['its navigation is a list', /\.crowded \.nav ul \{ flex-direction: column; \}/],
    ['its actions come after', /\.crowded \.panel\[data-open='true'\] \.actions \{ order: 1; flex-wrap: wrap;/],
  ])('%s', (_, rule) => {
    expect(block).toMatch(rule);
  });

  it('an opened panel under a header that stays at the top scrolls by itself', () => {
    expect(css).toMatch(
      /@media \(width < 64rem\) and \(height >= 30rem\) \{.*?\.header:has\(\[data-open='true'\]\) \{ max-block-size: 100dvh; overflow-y: auto; \}/,
    );
  });
});
