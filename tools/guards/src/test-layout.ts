// #500: the file sets of the test layout guard (tests/test-layout.test.ts), shared with the script that regenerates its
// allow-list (test-layout-allowlist.ts). Imports carry `.ts`, so Node runs the script without a build.
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { inRepo, repoRoot } from './repo.ts';

export const ALLOW_LIST = 'tools/guards/src/test-layout.allowlist.txt';
/** Every name vitest (or a careless copy) could treat as a test, so none goes unchecked. */
export const TEST_FILE = '*.{test,spec}.{ts,tsx,mts,cts,js,jsx,mjs,cjs}';
/** Never vitest tests: installed and built output, and the Playwright specs of @mish/ui (their own runner). */
const NOT_VITEST = [
  '**/node_modules/**',
  '**/dist/**',
  '**/.turbo/**',
  '**/.stryker-tmp/**',
  '**/storybook-static/**',
  'packages/ui/visual/**',
  'packages/ui/mf-fixture/**',
];
/** Under src/ for good, not on the allow-list. Stories are not test files at all. */
const PERMANENT_EXCEPTIONS = ['packages/service-kit/src/testing/**'];

/** Repository-relative POSIX paths matching `pattern`, without NOT_VITEST. */
export const glob = (pattern: string): string[] =>
  globSync(pattern, { cwd: repoRoot, exclude: NOT_VITEST }).map((file) => file.split(path.sep).join('/'));

/** Test files under a src/ folder of an app, a package or a tool, minus the permanent exceptions; sorted. */
export function testsInSrc(): string[] {
  return glob(`{apps,packages,tools}/*/src/**/${TEST_FILE}`)
    .filter((file) => !PERMANENT_EXCEPTIONS.some((exception) => path.matchesGlob(file, exception)))
    .sort();
}

export const ALLOW_LIST_HEADER = [
  '# #500: test files still under src/, allowed until their workspace moves its tests to tests/ (mirroring src/).',
  '# Regenerate after a move: pnpm --filter @mish/guards test-layout:allowlist. It only drops entries: a test under src/',
  '# that is not listed makes it fail and name the file (move the test to tests/ instead); --allow-add lets it grow.',
  '# tools/guards/tests/test-layout.test.ts fails on a test under src/ that is not listed and on an entry whose file is',
  '# gone.',
];

export function readAllowList(): string[] {
  return readFileSync(inRepo(ALLOW_LIST), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
}

/**
 * The allow-list after regeneration: the listed tests still under src/. It only shrinks: a test under src/ that the
 * list does not name is refused (it belongs in tests/), unless `allowAdd` is set explicitly.
 */
export function nextAllowList(
  current: readonly string[],
  found: readonly string[],
  allowAdd: boolean,
): { list: string[]; refused: string[] } {
  const refused = allowAdd ? [] : found.filter((file) => !current.includes(file));
  const list = allowAdd ? [...found] : found.filter((file) => current.includes(file));
  return { list: list.sort(), refused };
}
