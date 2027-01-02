import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps words whole in the tables on a phone is checked in the stylesheet.
const css = fs.readFileSync(path.join(__dirname, '../../src/usage/Usage.module.css'), 'utf8');

describe('the summary of use on a phone', () => {
  it('breaks a table cell only between words, unless one word is longer than its column', () => {
    expect(css).toMatch(/\.table th,\n\.table td \{\n {2}overflow-wrap: break-word;/);
    expect(css).not.toMatch(/overflow-wrap: anywhere|word-break/);
  });
});
