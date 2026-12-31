import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the pages from moving while they load is in the stylesheet (CLS <= 0.1).
describe('the documentation holds still while it loads (#666)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/docs/Docs.module.css'), 'utf8');
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');

  it('takes no width from a font: the reading font arrives after the first paint and `ch` would change with it', () => {
    expect(rules).not.toMatch(/--mish-size-measure|\d(ch|ex)\b/);
  });

  it('keeps the reading measure of the guide text as a multiple of the reading size', () => {
    expect(rules).toMatch(
      /\.guide > :is\(p, ol, ul, h2, h3\) \{[^}]*max-inline-size: calc\(var\(--mish-text-reading-size\) \* \d+\)/,
    );
  });
});

// NAV-021: on a computer the list and a guide are as wide as the navigation.
describe('the width of the documentation on a computer', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../src/docs/Docs.module.css'), 'utf8');

  it('#992: the column of the documentation is capped only below a computer', () => {
    expect(css).toMatch(
      /@media screen and \(width < 64rem\) \{\s*\.overview,\s*\.reading \{\s*max-inline-size: 47rem;/,
    );
    expect(css.match(/47rem/g)).toHaveLength(1);
  });
});
