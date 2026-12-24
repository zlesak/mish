import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom has no layout: what keeps the page from scrolling sideways on a phone (#727) is checked in the stylesheet.
describe('the account in the profile on a phone', () => {
  it('#727: a long name of the user wraps', () => {
    const css = fs.readFileSync(path.join(__dirname, '../../src/profile/ProfilePage.module.css'), 'utf8');
    expect(css).toMatch(/\.params dd \{[^}]*overflow-wrap: break-word/);
    expect(css).toMatch(/\.params div \{[^}]*flex-wrap: wrap/);
  });
});
