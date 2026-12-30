import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

// jsdom has no layout: checked in the stylesheet, and that the page template brings it.
const read = (file: string) => fs.readFileSync(path.join(__dirname, '../../src/layout', file), 'utf8');

it('#875: on a phone the footer is below the fold, so it does not move in sight when a list arrives', () => {
  expect(read('footerBelow.css')).toMatch(
    /@media screen and \(width < 48rem\) \{\s*#main-content \{\s*min-block-size: calc\(100svh - var\(--mish-size-header\)\);/,
  );
  expect(read('ShellPage.tsx')).toContain("import './footerBelow.css';");
});
