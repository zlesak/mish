import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

// jsdom has no layout: checked in the stylesheet.
const css = fs
  .readFileSync(path.join(__dirname, '../../../src/patterns/AppHeader/AppHeader.module.css'), 'utf8')
  .replace(/\s+/g, ' ');

it('#764: a field reached by the keyboard on a phone lands a step below the header', () => {
  // WebKit scrolls to the text in the field, which leaves the field's own edge and its focus ring that much higher.
  expect(css).toMatch(
    /:root:has\(:is\(input, textarea\):focus-visible\):not\(:has\(\.header \[data-open='true'\]\)\) \{ scroll-padding-block-start: calc\(var\(--header-row\) \+ var\(--mish-space-4\)\); \}/,
  );
});
