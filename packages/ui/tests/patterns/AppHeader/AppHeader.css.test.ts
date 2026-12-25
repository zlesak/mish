import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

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

describe('on paper (#825)', () => {
  it.each(['AppHeader/AppHeader.module.css', 'AppFooter/AppFooter.module.css'])('%s is not printed', (file) => {
    const styles = fs.readFileSync(path.join(__dirname, '../../../src/patterns', file), 'utf8');
    const name = file.startsWith('AppHeader') ? 'header' : 'footer';
    expect(styles.slice(styles.indexOf(`.${name} {`))).toMatch(
      new RegExp(`@media print \\{\\s*\\.${name} \\{\\s*display: none;`),
    );
  });
});
