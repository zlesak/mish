// FE-02 (#489, after #247): a `position: sticky` bar without a z-index sits in the page's base layer, so positioned
// content later in the DOM (a question card's move arrows, the 3D stage of a preview) paints over it while it scrolls
// under the bar, and a click aimed at the bar lands on the card. Every sticky rule therefore names its layer with a
// z-index token (no magic numbers: `var(--mish-z-…)`). jsdom has no layout, so this is checked in the stylesheets.
// tools/guards/turbo.json lists the stylesheets as inputs of the test task (turbo-inputs.test.ts), so a CSS change is
// never answered from the cache.
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const SOURCES = ['apps/*/src/**/*.css', 'packages/*/src/**/*.css'];

/**
 * Sticky rules that need no layer, `file rule-path` → why: nothing scrolls under them. The rule path includes the
 * enclosing at-rules and parent rules, and each entry must match exactly one rule, so another sticky `.model` (in
 * another block or a copy in the same block) is not exempt.
 */
const NO_LAYER_NEEDED: Record<string, string> = {
  'apps/chapters/src/reader/Reader.module.css @media (width >= 75rem) > .model':
    'the model column beside the text (wide layout): the text never scrolls under it, it scrolls itself',
  'apps/quizzes/src/overview/Overview.module.css .detailGrid':
    'the details of a question stick sideways only and are alone in their row: nothing scrolls under them',
  'apps/shell/src/layout/Contents.module.css @container (width >= 52rem) > .nav':
    'the contents beside the text in a column of their own (two-column layout): the text never scrolls under them',
};

interface Rule {
  /** Enclosing at-rules and rules, outermost first, then the rule's own prelude, joined with ` > `. */
  path: string;
  /** The rule's own declarations (not those of rules nested in it). */
  declarations: string;
}

/**
 * Every block of a stylesheet with its own declarations, at any depth: inside at-rules and in native CSS nesting
 * (`.bar { position: sticky; & .x { … } }` keeps `.bar`'s own declarations apart from the nested rule's). Comments
 * are dropped; strings containing braces or semicolons are not expected in these stylesheets (stylelint keeps
 * `content` out of the component CSS).
 */
export function rules(css: string): Rule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Rule[] = [];
  const stack: { prelude: string; declarations: string }[] = [{ prelude: '', declarations: '' }];
  let buffer = '';
  for (const char of text) {
    const top = stack[stack.length - 1]!;
    if (char === '{') {
      stack.push({ prelude: buffer.trim().replace(/\s+/g, ' '), declarations: '' });
      buffer = '';
    } else if (char === '}') {
      top.declarations += buffer;
      buffer = '';
      if (stack.length === 1) continue;
      stack.pop();
      out.push({
        path: [...stack.slice(1).map((frame) => frame.prelude), top.prelude].join(' > '),
        declarations: top.declarations,
      });
    } else if (char === ';') {
      top.declarations += `${buffer};`;
      buffer = '';
    } else {
      buffer += char;
    }
  }
  return out;
}

/** Paths of the rules that are sticky but set no z-index token. */
export function stickyWithoutLayer(css: string): string[] {
  return rules(css)
    .filter(({ declarations }) => /(^|;)\s*position\s*:\s*sticky\s*(?:!important\s*)?(;|$)/.test(declarations))
    .filter(
      ({ declarations }) =>
        !/(^|;)\s*z-index\s*:\s*var\(\s*--mish-z-[a-z]+\s*\)\s*(?:!important\s*)?(;|$)/.test(declarations),
    )
    .map(({ path }) => path);
}

const stickyRules = () =>
  SOURCES.flatMap((pattern) => globSync(pattern, { cwd: inRepo('.') })).flatMap((file) =>
    stickyWithoutLayer(readFileSync(inRepo(file), 'utf8')).map((path) => `${file} ${path}`),
  );

describe('FE-02: sticky bars stay above what scrolls under them', () => {
  it('#489: every sticky rule in the apps and packages sets a --mish-z- layer', () => {
    expect(stickyRules().filter((rule) => !(rule in NO_LAYER_NEEDED))).toEqual([]);
  });

  it('#489: every exception matches exactly one rule (none stale, none covering a second rule)', () => {
    const found = stickyRules();
    expect(
      Object.keys(NO_LAYER_NEEDED)
        .map((rule) => [rule, found.filter((f) => f === rule).length] as const)
        .filter(([, count]) => count !== 1),
    ).toEqual([]);
  });

  it('#489 mutant: a sticky rule without a layer, or with a raw number, is found; one with a token is not', () => {
    expect(
      stickyWithoutLayer(`
        /* .commented { position: sticky } */
        .plain { position: relative; }
        .bar { position: sticky; inset-block-start: 0; }
        .raw { position: sticky; z-index: 10; }
        .ok { position: sticky; z-index: var(--mish-z-header); }
        .important { position: sticky !important; }
        .importantOk { position: sticky !important; z-index: var(--mish-z-header) !important; }
        @media (width >= 75rem) { .wide { inset-block-start: 0; position: sticky } }
      `),
    ).toEqual(['.bar', '.raw', '.important', '@media (width >= 75rem) > .wide']);
  });

  it('#489 mutant: native nesting is walked, the layer of a nested rule does not count for its parent', () => {
    expect(
      stickyWithoutLayer(`
        .bar {
          display: flex;
          & .item { z-index: var(--mish-z-header); }
          position: sticky;
        }
        .ok {
          & .item { position: relative; }
          position: sticky;
          z-index: var(--mish-z-header);
        }
        .outer { .inner { position: sticky; } }
      `),
    ).toEqual(['.bar', '.outer > .inner']);
  });

  it('#489 mutant: a second sticky rule of an excepted path counts twice and fails the exception', () => {
    const css = '@media (width >= 75rem) { .model { position: sticky; } .model { position: sticky; } }';
    expect(stickyWithoutLayer(css)).toEqual(['@media (width >= 75rem) > .model', '@media (width >= 75rem) > .model']);
  });
});
