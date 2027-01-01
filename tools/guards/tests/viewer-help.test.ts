// The "?" of the viewer (a toggletip) opens over the page. A layout that takes it for an opened panel of the viewer and
// makes room for it moves the button from under the pointer, which closes the panel, which brings the button back,
// without end (#873). So every `:has()` that asks whether something is expanded leaves the toggletip's button out.
// jsdom has no layout, so this is checked in the stylesheets.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const SOURCES = ['apps/*/src/**/*.css', 'packages/*/src/**/*.css'];
const LEFT_OUT = ':not([data-toggletip] button)';

/** `:has()` that holds no "?", `file argument` → why. */
const NO_HELP_INSIDE: Record<string, string> = {
  "packages/ui/src/patterns/AppHeader/AppHeader.module.css :focus-visible, [data-tour-active], [aria-expanded='true']":
    'the header has no "?"',
  "packages/ui/src/patterns/AppHeader/AppHeader.module.css [data-header-stays], .header:not([data-away]), .header :focus-visible, .header [data-tour-active], .header [aria-expanded='true']":
    'the header has no "?"',
  "packages/ui/src/patterns/SaveBar/SaveBar.module.css [aria-expanded='true']": 'the check of a save bar has no "?"',
};

/** The arguments of every `:has()` that asks for an expanded element and does not leave the "?" out. */
export function countsHelp(css: string): string[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: string[] = [];
  for (const { index } of text.matchAll(/:has\(/g)) {
    const from = index + ':has('.length;
    let depth = 1;
    let to = from;
    for (; to < text.length && depth > 0; to++) depth += text[to] === '(' ? 1 : text[to] === ')' ? -1 : 0;
    const argument = text
      .slice(from, to - 1)
      .replace(/\s+/g, ' ')
      .trim();
    const expanded = argument.match(/\[aria-expanded[^\]]*\]/g) ?? [];
    const leftOut = argument.split(LEFT_OUT).length - 1;
    if (expanded.length > leftOut) found.push(argument);
  }
  return found;
}

const inSources = () =>
  SOURCES.flatMap((pattern) => globSync(pattern, { cwd: inRepo('.') })).flatMap((file) =>
    countsHelp(readFileSync(inRepo(file), 'utf8')).map((argument) => `${file} ${argument}`),
  );

describe('the "?" of the viewer is no opened panel', () => {
  it('#873: no layout of the apps and packages takes it for one', () => {
    expect(inSources().filter((found) => !(found in NO_HELP_INSIDE))).toEqual([]);
  });

  it('#873: every exception is still in its stylesheet', () => {
    expect(Object.keys(NO_HELP_INSIDE).filter((exception) => !inSources().includes(exception))).toEqual([]);
  });

  it('#873 mutant: a rule that counts it is found, also inside :not(); one that leaves it out is not', () => {
    expect(
      countsHelp(`
        /* .commented:has([aria-expanded='true']) {} */
        .a:has(button[aria-expanded='true']) { }
        .b:not(:has(.body button[aria-expanded="true"])) { }
        .c:has(button[aria-expanded='true']:not([data-toggletip] button)) { }
        .d:has([data-notice] > p) { }
        .e[aria-expanded='true'] { }
      `),
    ).toEqual(["button[aria-expanded='true']", '.body button[aria-expanded="true"]']);
  });
});
