import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// V11-9 (orchestrator, 1. 12.): `models` owns ports that `quizzes`, `chapters` and `assessment` implement from their
// own @Global modules, because all three import `models`. This proves the backend module graph (imports between
// apps/api/src/modules/<module> folders, test files excluded) stays acyclic, so a reverse import cannot sneak in.

const modulesDir = path.resolve(__dirname, '../../../src/modules');

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(full);
    return e.name.endsWith('.ts') && !/\.(test|fixture)\.ts$/.test(e.name) ? [full] : [];
  });
}

/** module → modules it imports (one level up, `../<module>`; deeper relative paths resolve to the same folder). */
function moduleGraph(): Map<string, Set<string>> {
  const graph = new Map<string, Set<string>>();
  for (const mod of fs.readdirSync(modulesDir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const deps = new Set<string>();
    for (const file of sourceFiles(path.join(modulesDir, mod.name))) {
      const text = fs.readFileSync(file, 'utf8');
      const rel = path.relative(path.join(modulesDir, mod.name), path.dirname(file));
      const depth = rel === '' ? 0 : rel.split(path.sep).length;
      const prefix = '../'.repeat(depth);
      for (const m of text.matchAll(/(?:from|import)\s*\(?\s*['"]((?:\.\.\/)+)([a-z-]+)(?:\/[^'"]*)?['"]/g)) {
        // `../` × (depth + 1) leaves this module's folder; fewer stays inside it.
        if (m[1] === `${prefix}../` && m[2] !== mod.name) deps.add(m[2]!);
      }
    }
    graph.set(mod.name, deps);
  }
  return graph;
}

function findCycle(graph: Map<string, Set<string>>): string[] | null {
  const state = new Map<string, 'open' | 'done'>();
  const stack: string[] = [];
  const visit = (node: string): string[] | null => {
    if (state.get(node) === 'done') return null;
    if (state.get(node) === 'open') return [...stack.slice(stack.indexOf(node)), node];
    state.set(node, 'open');
    stack.push(node);
    for (const next of graph.get(node) ?? []) {
      const cycle = visit(next);
      if (cycle) return cycle;
    }
    stack.pop();
    state.set(node, 'done');
    return null;
  };
  for (const node of graph.keys()) {
    const cycle = visit(node);
    if (cycle) return cycle;
  }
  return null;
}

describe('backend module graph (AR-03, V11-9 ports)', () => {
  it('has no import cycle between modules', () => {
    expect(findCycle(moduleGraph())).toBeNull();
  });

  it('models imports none of the modules that implement its ports; they import models', () => {
    const graph = moduleGraph();
    for (const implementer of ['quizzes', 'chapters', 'assessment']) {
      expect(graph.get('models')?.has(implementer), implementer).toBe(false);
    }
    expect(graph.get('quizzes')?.has('models')).toBe(true);
    expect(graph.get('chapters')?.has('models')).toBe(true);
    expect(graph.get('assessment')?.has('models')).toBe(true);
  });

  it('the detector finds a cycle (self-check)', () => {
    const graph = new Map([
      ['a', new Set(['b'])],
      ['b', new Set(['a'])],
    ]);
    expect(findCycle(graph)).toEqual(['a', 'b', 'a']);
  });
});
