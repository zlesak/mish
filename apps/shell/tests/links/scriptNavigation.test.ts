// NAV-031: the question about a link out of MISH is asked for links (`<a href>`). A page opened by script would not
// pass it, so every place that does that is listed here with what it opens.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** window.open, assigning the location, a form posted elsewhere, an embedded page, a link made and clicked. */
const OPENS =
  /\bwindow\.open\b|\bglobalThis\.open\b|location\.(assign|replace)\(|(window|document|globalThis)\.location(\.href)?\s*=[^=]|createElement\(('a'|"a")\)|<iframe\b|<form[^>]*\saction=/;

const ALLOWED = [
  // The dialog itself, after the confirmation.
  'apps/shell/src/links/OutsideLinkDialog.tsx',
  // Sign-in and sign-out: the identity provider's address.
  'packages/auth/src/auth.ts',
  'packages/auth/src/browser.ts',
];

const sources = ['apps', 'packages'].flatMap((group) =>
  readdirSync(path.join(root, group), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'api')
    .flatMap((entry) => {
      const src = path.join(root, group, entry.name, 'src');
      try {
        return readdirSync(src, { recursive: true, encoding: 'utf8' })
          .filter((file) => /\.tsx?$/.test(file) && !/\.stories\.|(^|\/)test(ing)?\//.test(file))
          .map((file) => path.join(group, entry.name, 'src', file));
      } catch {
        return [];
      }
    }),
);

describe('NAV-031: no way around the question', () => {
  it('opens pages by script only where the list says', () => {
    expect(sources.length).toBeGreaterThan(100);
    const found = sources.filter((file) => OPENS.test(readFileSync(path.join(root, file), 'utf8')));
    expect(found.sort()).toEqual([...ALLOWED].sort());
  });
});
