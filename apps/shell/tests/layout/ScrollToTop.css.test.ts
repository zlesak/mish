import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

// jsdom has no layout: checked in the stylesheet.
it('#661: the button back to the top stands above the cookie strip', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/layout/ScrollToTop.module.css'), 'utf8');
  expect(css.replace(/\s+/g, ' ')).toContain(
    'inset-block-end: calc( var(--mish-space-4) + var(--mish-cookie-bar-height, 0rem) + var(--mish-save-bar-height, 0rem) );',
  );
});
