import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: that what sits at the bottom edge stays above the cookie strip is checked in the stylesheets.
const css = (file: string) => fs.readFileSync(path.join(__dirname, '../src', file), 'utf8').replace(/\s+/g, ' ');
const bar = 'var(--mish-cookie-bar-height, 0rem)';

describe('above the cookie strip (#661)', () => {
  it.each([
    ['primitives/Toast/Toast.module.css', 'inset-block: 0 var(--mish-cookie-bar-height, 0);'],
    ['primitives/Toast/Toast.module.css', `min-block-size: min(12rem, 100% - ${bar});`],
    ['primitives/Toast/Toast.module.css', `anchor(--mish-floating start, calc(${bar} + var(--mish-space-2)))`],
    ['patterns/LazySection/LazySection.module.css', `inset-block-end: calc(var(--mish-space-2) + ${bar});`],
    ['patterns/LazySection/LazySection.module.css', `max( calc(var(--mish-space-2) + ${bar}),`],
    ['patterns/Tour/Tour.module.css', `max-block-size: min(60vh, 100vh - ${bar} - 2 * var(--mish-space-2));`],
    [
      'patterns/Tour/Tour.module.css',
      'calc(var(--mish-space-2) + var(--mish-cookie-bar-height, env(safe-area-inset-bottom, 0rem)))',
    ],
  ])('%s keeps %s', (file, declaration) => {
    expect(css(file)).toContain(declaration);
  });
});
