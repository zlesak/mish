import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps a listing from scrolling sideways on a phone (#727) is checked in the stylesheet.
const css = readFileSync(
  path.join(import.meta.dirname, '../../../src/patterns/EntityRow/EntityRow.module.css'),
  'utf8',
).replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector: string) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors!.split(',').some((s) => s.trim() === selector))
    .map(([, , body]) => body)
    .join('');

describe('the rows of a listing on a phone (#727)', () => {
  it('the column is no wider than the list', () => {
    expect(rule('.rows')).toContain('grid-template-columns: minmax(0, 1fr);');
  });

  it('a long name in the details of a row wraps, its label above it when there is no room', () => {
    expect(rule('.meta')).toContain('min-inline-size: 0;');
    expect(rule('.meta div')).toContain('flex-wrap: wrap;');
    expect(rule('.meta div')).toContain('min-inline-size: 0;');
    expect(rule('.meta dd')).toContain('min-inline-size: 0;');
    expect(rule('.meta dd')).toContain('overflow-wrap: break-word;');
  });

  it('a long name of the item and its description wrap', () => {
    expect(rule('.title')).toContain('overflow-wrap: anywhere;');
    expect(rule('.description')).toContain('overflow-wrap: anywhere;');
  });

  it('a clamped description ends at its second line, but prints whole', () => {
    expect(rule('.description[data-clamp]')).toContain('-webkit-line-clamp: 2;');
    expect(css).toMatch(/@media print \{\s*\.description\[data-clamp\] \{[^}]*display: block;/);
  });
});

describe('the card on a phone (#856)', () => {
  // The one block for a narrow screen ends the sheet: it has to win over the base rules of the same weight.
  const phone = css.slice(css.indexOf('@media screen and (width < 48rem)'));

  it('its block follows every rule it overrides', () => {
    expect(phone).not.toMatch(/\n\.meta \{/);
  });

  it('the picture is small and stands beside the text', () => {
    expect(phone).toMatch(/\.picture \{\s*inline-size: 5\.5rem;\s*\}/);
    expect(phone).toMatch(/\.rows:has\(\.picture\) \.main \{\s*flex-basis: 8rem;/);
    expect(rule('.picture img')).toContain('object-fit: contain;');
  });

  it('in a list with pictures a row without one has an icon of the same size', () => {
    const icon = rule('.rows:has(.picture) .row:not(:has(> .picture))::before');
    expect(icon).toContain('inline-size: 5.5rem;');
    expect(icon).toContain('aspect-ratio: 4 / 3;');
    expect(icon).toContain('background-image: url(');
    // Only on a phone: a wide screen has no empty place.
    expect(css.slice(0, css.indexOf(phone))).not.toContain('::before');
  });

  it('the badges are the first items of the line with the details, after the title and the description', () => {
    expect(phone).toMatch(/\.titleRow,\s*\.badges,\s*\.meta \{\s*display: contents;/);
    expect(phone).toMatch(/\.title,\s*\.description \{\s*flex: 0 0 100%;/);
    expect(phone).toMatch(/\.badges > \* \{\s*order: 1;/);
    expect(phone).toMatch(/\.meta > \* \{\s*order: 2;/);
  });
});
