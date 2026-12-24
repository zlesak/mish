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
