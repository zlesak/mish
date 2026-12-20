// #500 (TS-09): tests live only in a tests/ folder next to src/ that mirrors it (packages/x/src/a/b.ts →
// packages/x/tests/a/b.test.ts); test-only helpers and fixtures live there too. This guard keeps it so:
// - no test file (any *.test.* or *.spec.* name) under any src/ folder of the repository. Stories are not test files
//   (Storybook reads them from src/), and packages/service-kit/src/testing is a published test-support API without
//   test files of its own;
// - every test file of a workspace (Playwright's folders aside) is run by its vitest config, as vitest itself lists it,
//   and type-checked by its tsconfig.json (`tsc --noEmit`), so a test cannot silently stop running or being checked.
//   Every `test` script is plain `vitest run`, which this relies on.
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { createVitest } from 'vitest/node';
import { describe, expect, it } from 'vitest';
import { inRepo, repoRoot } from '../src/repo';

/** Every name vitest (or a careless copy) could treat as a test, so none goes unchecked. */
const TEST_FILE = '*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';
/** Never tests of a workspace: installed and built output, and the Playwright specs of @mish/ui (their own runner). */
const NOT_VITEST = [
  '**/node_modules',
  '**/node_modules/**',
  '**/dist/**',
  '**/.turbo/**',
  '**/.stryker-tmp/**',
  '**/storybook-static/**',
  'packages/ui/visual/**',
  'packages/ui/mf-fixture/**',
];

/** Paths under `cwd` (POSIX, relative to it) matching `pattern`, without NOT_VITEST. */
const glob = (pattern: string, cwd = repoRoot): string[] =>
  globSync(pattern, { cwd, exclude: NOT_VITEST }).map((file) => file.split(path.sep).join('/'));

/** Test files under any src/ folder below `cwd` (the repository), sorted. */
function testsInSrc(cwd = repoRoot): string[] {
  return glob(`**/src/**/${TEST_FILE}`, cwd).sort();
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
  it('no test file under any src/ folder (move it to tests/, mirroring src/)', () => {
    expect(testsInSrc()).toEqual([]);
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
    expect(glob(`apps/api/tests/**/${TEST_FILE}`).length).toBeGreaterThan(0);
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
  it('a test file under any src/ is found (a tree of its own); stories, helpers, tests/ and node_modules are not', () => {
    const tree = mkdtempSync(path.join(os.tmpdir(), 'test-layout-'));
    try {
      const files = [
        'apps/x/src/a.test.ts',
        'packages/y/src/deep/B.spec.tsx',
        'tools/z/src/c.test.mjs',
        'e2e/src/d.test.ts',
        'packages/y/src/B.stories.tsx',
        'packages/y/src/testing/index.ts',
        'packages/y/src/x.fixture.ts',
        'apps/x/tests/a.test.ts',
        'apps/x/node_modules/dep/src/e.test.ts',
        'apps/x/dist/src/f.test.js',
      ];
      for (const file of files) {
        mkdirSync(path.join(tree, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(tree, file), '');
      }
      expect(testsInSrc(tree)).toEqual([
        'apps/x/src/a.test.ts',
        'e2e/src/d.test.ts',
        'packages/y/src/deep/B.spec.tsx',
        'tools/z/src/c.test.mjs',
      ]);
    } finally {
      rmSync(tree, { recursive: true, force: true });
    }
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
});
