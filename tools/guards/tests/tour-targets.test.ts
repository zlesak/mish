// #456: the guided tour's steps point at `data-tour="…"` targets in the shell, @mish/ui and the remotes. A target that
// is renamed or removed would only make its step skip itself at runtime, silently; this guard fails instead. It also
// fails on a `data-tour` that no step uses (a leftover).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

const SOURCE_ROOTS = [
  'apps/shell/src',
  'apps/models/src',
  'apps/chapters/src',
  'apps/quizzes/src',
  'apps/courses/src',
  'packages/ui/src',
];

function sources(root: string): string[] {
  return readdirSync(inRepo(root), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file))
    .map((file) => path.join(root, file));
}

/** `data-tour="name"` attributes in the app's own code (not tests or stories), by name → files. */
function markedTargets(): Map<string, string[]> {
  const marked = new Map<string, string[]>();
  for (const file of SOURCE_ROOTS.flatMap(sources)) {
    for (const match of readFileSync(inRepo(file), 'utf8').matchAll(/data-tour="([a-z0-9]+(?:-[a-z0-9]+)*)"/g)) {
      marked.set(match[1]!, [...(marked.get(match[1]!) ?? []), file]);
    }
  }
  return marked;
}

/** `target: '…'` of every step in the shell's tour definitions. */
function stepTargets(): Set<string> {
  const source = readFileSync(inRepo('apps/shell/src/tour/definitions.ts'), 'utf8');
  return new Set([...source.matchAll(/\btarget: '([^']+)'/g)].map((match) => match[1]!));
}

describe('guided tour targets (#456)', () => {
  it('every step’s target is marked somewhere in the app', () => {
    const marked = markedTargets();
    const targets = stepTargets();
    expect(targets.size).toBeGreaterThan(10);
    expect([...targets].filter((name) => !marked.has(name))).toEqual([]);
  });

  it('every data-tour in the app is a step’s target', () => {
    const targets = stepTargets();
    expect([...markedTargets().keys()].filter((name) => !targets.has(name))).toEqual([]);
  });
});
