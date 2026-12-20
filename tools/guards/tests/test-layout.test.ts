// #500: tests live in a tests/ folder next to src/ that mirrors it (packages/x/src/a/b.ts → packages/x/tests/a/b.test.ts).
// This guard keeps the layout while the tests move, one workspace per PR:
// - no *.test.ts(x) under any src/ except the allow-list (today's colocated tests; each move shrinks it, and an entry
//   whose file is gone fails, so the list cannot go stale). Permanent exceptions: stories (not tests; Storybook reads
//   them from src/) and packages/service-kit/src/testing (a published test-support API);
// - every test file of a workspace (any *.test.* or *.spec.* name, Playwright's folders aside) is run by its vitest
//   config, as vitest itself lists it, and type-checked by its tsconfig.json (`tsc --noEmit`), so a moved test cannot
//   silently stop running or being checked. Every `test` script is plain `vitest run`, which this relies on.
// Regenerate the allow-list after a move: pnpm --filter @mish/guards test-layout:allowlist.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { createVitest } from 'vitest/node';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';
import { glob, nextAllowList, readAllowList, TEST_FILE, testsInSrc } from '../src/test-layout';

const allowList = readAllowList;

/** Test files under src/ that the allow-list does not name, and allow-list entries without their file. */
function layoutProblems(
  found: readonly string[],
  allowed: readonly string[],
): { unexpected: string[]; stale: string[] } {
  return {
    unexpected: found.filter((file) => !allowed.includes(file)),
    stale: allowed.filter((file) => !found.includes(file)),
  };
}

/** Workspaces with tests: every app, package and tool with a vitest config. */
const workspaces = glob('{apps,packages,tools}/*/vitest.config.{ts,mts}').map((config) => ({
  dir: path.posix.dirname(config),
  config,
}));

/**
 * Test files of a workspace that its vitest config does not run: vitest itself lists what `vitest run` (every
 * workspace's `test` script) would run, include, exclude and defaults applied, and the rest is reported.
 */
async function notRunByVitest(dir: string, config: string, files: readonly string[]): Promise<string[]> {
  const vitest = await createVitest(
    'test',
    { root: inRepo(dir), config: inRepo(config), watch: false, run: true, reporters: [] },
    { logLevel: 'silent' },
  );
  try {
    const run = new Set((await vitest.globTestSpecifications()).map((spec) => spec.moduleId));
    return files.filter((file) => !run.has(inRepo(file)));
  } finally {
    await vitest.close();
  }
}

/** Test files of a workspace that its tsconfig.json (the `typecheck` program) does not contain. */
function notTypeChecked(dir: string, files: readonly string[]): string[] {
  const parsed = ts.getParsedCommandLineOfConfigFile(inRepo(`${dir}/tsconfig.json`), undefined, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (diagnostic) => {
      throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    },
  });
  if (!parsed) throw new Error(`${dir}/tsconfig.json cannot be read`);
  const program = new Set(parsed.fileNames.map((file) => path.resolve(file)));
  return files.filter((file) => !program.has(inRepo(file)));
}

describe('#500: tests live in tests/, mirroring src/', () => {
  it('the allow-list is sorted and has no duplicates', () => {
    const list = allowList();
    expect(list).toEqual([...new Set(list)].sort());
  });

  it('no test file under src/ except the allow-list (move it to tests/, mirroring src/)', () => {
    expect(layoutProblems(testsInSrc(), allowList()).unexpected).toEqual([]);
  });

  it('every allow-listed file still exists under src/ (remove the entry of a moved test)', () => {
    expect(layoutProblems(testsInSrc(), allowList()).stale).toEqual([]);
  });

  it('every workspace runs its tests with plain `vitest run` (what the coverage check below assumes)', () => {
    const scripts = workspaces.map(({ dir }) => {
      const manifest = JSON.parse(readFileSync(inRepo(`${dir}/package.json`), 'utf8')) as {
        scripts?: Record<string, string>;
      };
      return [dir, manifest.scripts?.['test']];
    });
    expect(scripts.filter(([, script]) => script !== 'vitest run')).toEqual([]);
  });

  it('the guard sees the workspaces and their tests', () => {
    expect(workspaces.map(({ dir }) => dir)).toEqual(expect.arrayContaining(['apps/api', 'packages/tokens']));
    expect(glob(`packages/tokens/tests/**/${TEST_FILE}`).length).toBeGreaterThan(0);
  });

  it.each(workspaces)(
    '$dir: every test file is run by its vitest config and type-checked by its tsconfig',
    async ({ dir, config }) => {
      const files = glob(`${dir}/**/${TEST_FILE}`);
      expect(await notRunByVitest(dir, config, files)).toEqual([]);
      expect(notTypeChecked(dir, files)).toEqual([]);
    },
  );
});

describe('#500: the layout guard fires on mutants', () => {
  it('regenerating the allow-list only drops entries; a new test under src/ is refused unless --allow-add', () => {
    const current = ['packages/x/src/a.test.ts', 'packages/x/src/moved.test.ts'];
    const found = ['packages/x/src/new.test.ts', 'packages/x/src/a.test.ts'];
    expect(nextAllowList(current, found, false)).toEqual({
      list: ['packages/x/src/a.test.ts'],
      refused: ['packages/x/src/new.test.ts'],
    });
    expect(nextAllowList(current, found, true)).toEqual({
      list: ['packages/x/src/a.test.ts', 'packages/x/src/new.test.ts'],
      refused: [],
    });
  });

  it('a new test under src/ and an entry of a moved test are reported', () => {
    const allowed = ['packages/x/src/a.test.ts', 'packages/x/src/moved.test.ts'];
    const found = ['packages/x/src/a.test.ts', 'packages/x/src/new.test.ts'];
    expect(layoutProblems(found, allowed)).toEqual({
      unexpected: ['packages/x/src/new.test.ts'],
      stale: ['packages/x/src/moved.test.ts'],
    });
  });

  it('a test outside the vitest include is reported', async () => {
    const stray = 'packages/tokens/other/stray.test.ts';
    expect(await notRunByVitest('packages/tokens', 'packages/tokens/vitest.config.ts', [stray])).toEqual([stray]);
  });

  it('a *.spec.* or *.test.mts/.cts/.js file counts as a test file, a story or a helper does not', () => {
    for (const name of ['x.spec.ts', 'x.test.mts', 'x.test.cts', 'x.test.js', 'X.spec.tsx']) {
      expect(path.matchesGlob(name, TEST_FILE)).toBe(true);
    }
    for (const name of ['X.stories.tsx', 'render.tsx', 'x.fixture.ts'])
      expect(path.matchesGlob(name, TEST_FILE)).toBe(false);
  });

  it('a test outside the tsconfig include is reported', () => {
    const stray = 'packages/tokens/other/stray.test.ts';
    expect(notTypeChecked('packages/tokens', [stray])).toEqual([stray]);
  });

  it('a test file under src/ is found, a story and the kit testing API are not', () => {
    const found = testsInSrc();
    // A test not moved yet (apps/api moves last, #500); once none is left, this needs a test placed under src/.
    expect(found).toContain('apps/api/src/app.test.ts');
    expect(found.some((file) => file.endsWith('.stories.tsx'))).toBe(false);
    expect(found.some((file) => file.startsWith('packages/service-kit/src/testing/'))).toBe(false);
  });
});
