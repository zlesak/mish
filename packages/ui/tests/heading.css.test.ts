// #1056: at double text size on a phone the widest title of the application ("Dokumentace") must stay on one line.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.join(__dirname, '../src/global.css'), 'utf8');

/** "Dokumentace" in the heading font is this many times the font size wide (measured: 274px at 40px). */
const WORD_EM = 6.85;

/** The vw cap of a heading's font size. */
const cap = (tag: string) =>
  Number(
    new RegExp(`\\n${tag}\\s*{[^}]*font-size:\\s*min\\(var\\(--mish-text-${tag}-size\\),\\s*([\\d.]+)vw\\)`).exec(
      css,
    )?.[1],
  );

describe('headings on a phone with doubled text', () => {
  it.each([280, 320, 360, 390, 430])('fits "Dokumentace" into %ipx', (width) => {
    // The page's side padding is 1rem on each side, 32px each at double text size.
    expect((WORD_EM * cap('h1') * width) / 100).toBeLessThanOrEqual(width - 64);
  });

  // The token sizes grow from h3 to h1, so a lower level stays no larger when its cap is no wider.
  it('keeps a lower level no larger than the one above it', () => {
    expect(cap('h2')).toBeLessThanOrEqual(cap('h1'));
    expect(cap('h3')).toBeLessThanOrEqual(cap('h2'));
  });
});
