import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

// jsdom has no layout: checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../../src/editor/Editor.module.css'), 'utf8').replace(/\s+/g, ' ');

it('#875: the list of areas ends after a whole option', () => {
  expect(css).toContain('max-block-size: calc(5 * var(--mish-size-target-min) + 2 * var(--mish-border-width));');
});

it('#875: in a low window the notice of the bar leaves room for the buttons under it', () => {
  expect(css).toContain(
    '@media (height < 30rem) { .blockedNotice { max-block-size: max(6rem, 100svh - 12rem); overflow: auto; /* Scrolled to with the focus, the buttons come with it. */ scroll-margin-block-end: 6rem; } }',
  );
});

it('#875: the model is no higher than leaves room for the fields above it', () => {
  expect(css).toMatch(
    /\.scene \{[^}]*inline-size: 100%;[^}]*max-inline-size: max\(26\.75rem, \(100svh - 20rem\) \* 4 \/ 3\);/,
  );
});

it('#994: keeps no style that nothing uses', () => {
  for (const name of ['findingLink', 'dialogList']) expect(css).not.toContain(`.${name} `);
});
