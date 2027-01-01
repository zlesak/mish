// #1056: at double text size on a phone the widest title of the application ("Dokumentace") must stay on one line.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const css = readFileSync(path.join(__dirname, '../src/global.css'), 'utf8');

/** "Dokumentace" in the heading font is this many times the font size wide (measured: 274px at 40px). */
const WORD_EM = 6.85;

describe('h1 on a phone with doubled text', () => {
  const share = Number(/\nh1\s*{[^}]*font-size:\s*min\(var\(--mish-text-h1-size\),\s*([\d.]+)vw\)/.exec(css)?.[1]);

  it.each([280, 320, 360, 390, 430])('fits "Dokumentace" into %ipx', (width) => {
    // The page's side padding is 1rem on each side, 32px each at double text size.
    expect((WORD_EM * share * width) / 100).toBeLessThanOrEqual(width - 64);
  });
});
