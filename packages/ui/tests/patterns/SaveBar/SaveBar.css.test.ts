import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

// jsdom has no layout: checked in the stylesheet.
const css = fs
  .readFileSync(path.join(__dirname, '../../../src/patterns/SaveBar/SaveBar.module.css'), 'utf8')
  .replace(/\s+/g, ' ');

it('#247, #660: the bar sticks above the cookie strip and on the header layer, over the toolbar of the editor', () => {
  expect(css).toMatch(/\.bar \{[^}]*position: sticky;/);
  expect(css).toContain('inset-block-end: var(--mish-cookie-bar-height, env(safe-area-inset-bottom, 0));');
  expect(css).toMatch(/\.bar \{[^}]*z-index: var\(--mish-z-header\);/);
});

it('#660: what takes the focus stays above the bar', () => {
  expect(css).toMatch(/:global\(html\):has\(\.bar\) \{[^}]*scroll-padding-block-end:/);
  expect(css).toContain('var(--mish-save-bar-height, 0rem)');
});

it('#660: the bar stays in the page in a low window, when let go and in print', () => {
  expect(css).toMatch(/\.bar\[data-unstuck\] \{ position: static;/);
  expect(css).toMatch(/@media \(height < 30rem\) \{ \.bar \{ position: static;/);
  expect(css).toMatch(/@media print \{ \.bar \{ position: static;/);
});

it('#660: the controls of the bar leave the padding only while it sticks', () => {
  expect(css).toMatch(
    /@media \(height >= 30rem\) \{ \.bar:not\(\[data-unstuck\]\) :is\(a, button, \[tabindex\]\) \{ scroll-margin-block-end:/,
  );
  expect(css.match(/scroll-margin-block-end/g)).toHaveLength(1);
});

it('#660: the messages of a narrow bar are kept lower, so that the form stays in sight', () => {
  expect(css).toMatch(/@container save-bar \(width < 40rem\) \{.*\.notices \{ max-block-size: 20svh;/);
});
