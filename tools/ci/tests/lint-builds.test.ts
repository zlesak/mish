// #936: lint reads the types of the workspaces a package depends on. Every lint task therefore runs after their builds
// (without them the types are missing: false reports, hidden true ones) and has their files in its cache key (a new
// `@deprecated` or a function made async is reported in callers that did not change).
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../../..');

interface Task {
  taskId: string;
  task: string;
  package: string;
  command: string;
  dependencies: string[];
}

/** The task graph as turbo resolves it from the root turbo.json and the packages' own. */
function graph(tasks: string[]): Map<string, Task> {
  const out = execFileSync(path.join(root, 'node_modules/.bin/turbo'), ['run', ...tasks, '--dry=json'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return new Map((JSON.parse(out) as { tasks: Task[] }).tasks.map((t) => [t.taskId, t]));
}

/** Everything that runs before a task. */
function before(tasks: Map<string, Task>, id: string, seen = new Set<string>()): Set<string> {
  for (const dependency of tasks.get(id)?.dependencies ?? []) {
    if (seen.has(dependency)) continue;
    seen.add(dependency);
    before(tasks, dependency, seen);
  }
  return seen;
}

/**
 * `lint task: build it does not wait for`. The builds a package needs are those its own build would wait for (turbo's
 * `^build`, a dependency without a build script included: it carries that package's files into the cache key).
 */
function missing(tasks: Map<string, Task>, except: readonly string[]): string[] {
  const lints = [...tasks.values()].filter((t) => t.task === 'lint' && t.command !== '<NONEXISTENT>');
  return lints
    .filter((lint) => !except.includes(lint.package))
    .flatMap((lint) => {
      const waited = before(tasks, lint.taskId);
      return [...before(tasks, `${lint.package}#build`)]
        .filter((build) => !waited.has(build))
        .map((build) => `${lint.taskId}: ${build}`);
    });
}

// The guards depend on the apps only so that a change there runs them; they read no type of theirs (tools/guards/turbo.json).
const EXCEPT = ['@mish/guards'];

describe('#936: lint keeps depending on the builds', () => {
  const tasks = graph(['lint', 'build']);

  it('every lint task waits for the builds of the workspaces its package depends on', () => {
    expect(missing(tasks, EXCEPT)).toEqual([]);
    // Not empty by accident: a package with a built dependency, and one with a source-only dependency.
    expect(before(tasks, '@mish/api#lint')).toContain('@mish/service-kit#build');
    expect(before(tasks, '@mish/access#lint')).toContain('@mish/ui#build');
  });

  it('mutant: without the dependency the lint tasks are reported', () => {
    const bare = new Map([...tasks].map(([id, t]) => [id, t.task === 'lint' ? { ...t, dependencies: [] } : t]));
    expect(missing(bare, EXCEPT)).toContain('@mish/api#lint: @mish/service-kit#build');
  });
});
