// NAV-031: the question about a link out of MISH is asked for links (`<a href>`). A page opened by script would not
// pass it, so every place that does that is listed here with what it opens.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../../', import.meta.url));

/** window.open, assigning the location, a form posted elsewhere, an embedded page, a link made and clicked. */
const OPENS =
  /\b(window|globalThis)\.open\b|location\.(assign|replace)\(|location\.href\s*=(?!=)|(window|document|globalThis)\.location\s*=(?!=)|createElement\(('a'|"a")\)|<iframe\b|<form\b(=>|[^>])*\s(action|formAction)=/;
/** `open(address)` without `window`; a file with an `open` of its own means that one. */
const BARE_OPEN = /(?<![\w.$#]|function )open\((?!\))/;
const OWN_OPEN = /\b(function|const|let|var)\s+open\b|[{,]\s*open\s*[,}:=]/;

const opens = (code: string) => OPENS.test(code) || (BARE_OPEN.test(code) && !OWN_OPEN.test(code));

const ALLOWED = [
  // The dialog itself, after the confirmation.
  'apps/shell/src/links/OutsideLinkDialog.tsx',
  // The summary of use as CSV: a download of the page's own blob, no page is opened.
  'apps/shell/src/usage/csv.ts',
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
  it.each([
    'window.open(url)',
    'open(url)',
    "open(url, '_blank')",
    'location.href = url',
    'window.location = url',
    'location.assign(url)',
    '<form onSubmit={() => send()} action={url}>',
  ])('finds %s', (code) => expect(opens(code)).toBe(true));

  it.each([
    'const location = useLocation()',
    'if (location.href === url) return',
    'actions.open(id)',
    'function open(id: string) {}',
    'const open = (id: string) => go(id); open(id)',
    '<form onSubmit={() => send()}>',
  ])('lets %s be', (code) => expect(opens(code)).toBe(false));

  it('opens pages by script only where the list says', () => {
    expect(sources.length).toBeGreaterThan(100);
    const found = sources.filter((file) => opens(readFileSync(path.join(root, file), 'utf8')));
    expect(found.sort()).toEqual([...ALLOWED].sort());
  });
});
