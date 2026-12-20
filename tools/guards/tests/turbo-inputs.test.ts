// #489 (DEVCR r1): the guards read files of other workspaces, which turbo does not hash for this package by default. A
// change there must rerun the guards instead of replaying a cached pass, so every file they read is an input of the
// test task in tools/guards/turbo.json. One file of each kind a guard reads is checked here; a new kind of file read
// by a guard belongs in both lists.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { inRepo } from '../src/repo';

/** A file of each kind the guards read outside tools/guards, → the guard that reads it. */
const READ_BY_GUARDS: Record<string, string> = {
  'apps/quizzes/src/editor/Editor.module.css': 'sticky-layer, tokens-defined (app CSS)',
  'packages/ui/src/primitives/Dialog/Dialog.module.css': 'sticky-layer, tokens-defined (package CSS)',
  'apps/shell/src/tour/definitions.ts': 'tour-targets, tokens-defined, react-router-surface (app sources)',
  'packages/ui/src/primitives/Menu/Menu.tsx': 'csp-react-aria, tour-targets (package sources)',
  'packages/tokens/generated/tokens.css': 'tokens-defined (the token source)',
  'apps/shell/package.json': 'mf-singletons (app manifests)',
  'packages/ui/package.json': 'mf-singletons, csp-react-aria (package manifests)',
  'apps/shell/rsbuild.config.ts': 'mf-singletons (shared singletons)',
  'apps/shell/tsconfig.json': 'eslint-mutants (the resolver of the boundaries rules)',
  'packages/ui/tsconfig.json': 'eslint-mutants (the resolver of the boundaries rules)',
  'packages/tokens/tests/contrast.test.ts': 'test-layout (tests/ folders)',
  'tools/mf-config/src/serve.ts': 'test-layout (tool sources)',
  'tools/ci/tests/realm.test.ts': 'test-layout (tools/ tests/ folders)',
  'apps/api/vitest.config.mts': 'test-layout (vitest includes)',
  'packages/tokens/vitest.config.ts': 'test-layout (vitest includes)',
  'tools/ci/vitest.config.ts': 'test-layout (vitest includes)',
  'tools/ci/tsconfig.json': 'test-layout (tsconfig includes)',
  'tools/ci/package.json': 'test-layout (the test script)',
  'packages/i18n/scripts/pseudo.test.ts': 'test-layout (a test file outside src/ and tests/)',
  'infra/nginx/snippets/headers-page.conf': 'csp-react-aria (the page CSP)',
  'pnpm-lock.yaml': 'csp-react-aria (the installed React Aria)',
};

const ROOT = '$TURBO_ROOT$/';

function testInputs(): string[] {
  const config = ts.parseConfigFileTextToJson('turbo.json', readFileSync(inRepo('tools/guards/turbo.json'), 'utf8'))
    .config as { tasks: { test?: { inputs?: string[] } } };
  return config.tasks.test?.inputs ?? [];
}

/** Files of READ_BY_GUARDS that no repository-rooted input matches. */
function uncovered(inputs: readonly string[]): string[] {
  const rooted = inputs.filter((input) => input.startsWith(ROOT)).map((input) => input.slice(ROOT.length));
  return Object.keys(READ_BY_GUARDS).filter((file) => !rooted.some((glob) => path.matchesGlob(file, glob)));
}

describe('#489: the guards rerun when a file they read changes', () => {
  it('the test task keeps the package’s own files as inputs', () => {
    expect(testInputs()).toContain('$TURBO_DEFAULT$');
  });

  it('every kind of file the guards read is an input of the test task', () => {
    expect(Object.keys(READ_BY_GUARDS).filter((file) => !existsSync(inRepo(file)))).toEqual([]);
    expect(uncovered(testInputs())).toEqual([]);
  });

  it('mutant (#500 DEVCR MAJOR-1): without the test-file globs a test outside src/ and tests/ is reported', () => {
    const narrowed = testInputs().filter((input) => !/\*\.(test|spec)\.\*$/.test(input));
    expect(uncovered(narrowed)).toContain('packages/i18n/scripts/pseudo.test.ts');
  });

  it('mutant: without the app sources as input the app CSS is reported', () => {
    expect(uncovered(testInputs().filter((input) => input !== `${ROOT}apps/*/src/**`))).toContain(
      'apps/quizzes/src/editor/Editor.module.css',
    );
  });
});
