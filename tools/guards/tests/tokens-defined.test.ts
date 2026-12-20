// FE-02 (#247): every `var(--mish-…)` without a fallback names a custom property that exists. A misspelt or never
// defined token (`--mish-space-5`, the token scale has 4, 6, 8…) makes the whole declaration invalid at computed-value
// time: the padding of a card silently became 0. stylelint cannot see it (it does not know the token source).
import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const SOURCES = ['apps/*/src/**/*.{css,ts,tsx}', 'packages/*/src/**/*.{css,ts,tsx}'];

/** Custom properties defined anywhere: the token source and properties a stylesheet or component sets itself. */
function definedProperties(): Set<string> {
  const defined = new Set<string>();
  const add = (text: string) => {
    for (const m of text.matchAll(/(--mish-[a-z0-9-]+)\s*:/g)) defined.add(m[1]!);
    // Set from script (style.setProperty('--mish-…', …)) or as a React style key ('--mish-…': …).
    for (const m of text.matchAll(/['"](--mish-[a-z0-9-]+)['"]/g)) defined.add(m[1]!);
  };
  add(readFileSync(inRepo('packages/tokens/generated/tokens.css'), 'utf8'));
  for (const file of SOURCES.flatMap((pattern) => globSync(pattern, { cwd: inRepo('.') })))
    add(readFileSync(inRepo(file), 'utf8'));
  return defined;
}

/** `var(--mish-x)` uses without a fallback (a fallback `var(--mish-x, 0rem)` is an intended optional property). */
function undefinedUses(text: string, defined: ReadonlySet<string>): string[] {
  return [...text.matchAll(/var\(\s*(--mish-[a-z0-9-]+)\s*\)/g)].map((m) => m[1]!).filter((name) => !defined.has(name));
}

describe('FE-02: tokens that are used exist', () => {
  const defined = definedProperties();

  it('#247: no source uses an undefined --mish- property without a fallback', () => {
    const offenders = SOURCES.flatMap((pattern) => globSync(pattern, { cwd: inRepo('.') })).flatMap((file) =>
      undefinedUses(readFileSync(inRepo(file), 'utf8'), defined).map((name) => `${file}: ${name}`),
    );
    expect(offenders).toEqual([]);
  });

  it('#247 mutant: an undefined token is found; a defined one and one with a fallback are not', () => {
    expect(
      undefinedUses(
        '.card { padding: var(--mish-space-5); gap: var(--mish-space-4); bottom: var(--mish-cookie-x, 0rem) }',
        defined,
      ),
    ).toEqual(['--mish-space-5']);
  });
});
