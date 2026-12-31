// Each mutant is a virtual file placed at a real path in the monorepo and linted with the root eslint.config.js.
// The file never exists on disk, so `eslint .` stays green, while this test fails if a rule stops firing
// (deleted, renamed, mis-scoped by a glob, or the boundaries element patterns drift from the folder layout).
import { ESLint } from 'eslint';
import { beforeAll, describe, expect, it } from 'vitest';
import { inRepo, repoRoot } from '../src/repo';

let eslint: ESLint;
// The type-aware rules need a file of a tsconfig: their mutants take the path of a real file, the others run without.
let typed: ESLint;
beforeAll(() => {
  eslint = new ESLint({
    cwd: repoRoot,
    overrideConfig: {
      files: ['**/*.{ts,tsx}'],
      languageOptions: { parserOptions: { projectService: false } },
      rules: {
        '@typescript-eslint/no-deprecated': 'off',
        '@typescript-eslint/no-floating-promises': 'off',
        '@typescript-eslint/no-misused-promises': 'off',
      },
    },
  });
  typed = new ESLint({ cwd: repoRoot });
});

async function lint(relativePath: string, code: string, linter = eslint): Promise<ESLint.LintResult> {
  const [result] = await linter.lintText(code, { filePath: inRepo(relativePath) });
  if (!result) throw new Error(`no lint result for ${relativePath}`);
  // A parse error would also produce an error; make sure the mutant is valid code and the rule is what fires.
  expect(result.messages.filter((m) => m.fatal)).toEqual([]);
  return result;
}

const ruleIds = (result: ESLint.LintResult): (string | null)[] => result.messages.map((m) => m.ruleId);

interface Mutant {
  rule: string;
  name: string;
  file: string;
  code: string;
  expectRule: string;
}

const mutants: Mutant[] = [
  {
    rule: 'AR-03',
    name: 'backend module imports another module internals',
    file: 'apps/api/src/modules/other/other.service.ts',
    code: "import { PingService } from '../ping/ping.service';\nexport const service = PingService;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'AR-03',
    name: 'app root imports a module file other than index.ts',
    file: 'apps/api/src/other.module.ts',
    code: "import { PingModule } from './modules/ping/ping.module';\nexport const imported = PingModule;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'MF-02',
    name: 'remote imports another remote',
    file: 'apps/chapters/src/App.tsx',
    code: "import ModelsApp from '../../models/src/App';\nexport const Remote = ModelsApp;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'MF-02',
    name: 'remote imports from the shell',
    file: 'apps/models/src/Mutant.tsx',
    code: "import { remotes } from '../../shell/src/remotes';\nexport const all = remotes;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'MF-03',
    name: 'shell imports a remote by path instead of Module Federation',
    file: 'apps/shell/src/Mutant.tsx',
    code: "import ModelsApp from '../../models/src/App';\nexport const Remote = ModelsApp;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'boundaries',
    name: 'frontend imports backend code',
    file: 'apps/models/src/Mutant.tsx',
    code: "import { PingModule } from '../../api/src/modules/ping';\nexport const imported = PingModule;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'FE-06',
    name: 'literal text in JSX',
    file: 'apps/models/src/Mutant.tsx',
    code: 'export function Mutant() {\n  return <p>Modely</p>;\n}\n',
    expectRule: 'i18next/no-literal-string',
  },
  {
    rule: 'FE-06',
    name: 'literal user-visible attribute in JSX',
    file: 'apps/shell/src/Mutant.tsx',
    code: 'export function Mutant() {\n  return <button type="button" aria-label="Zavřít" />;\n}\n',
    expectRule: 'i18next/no-literal-string',
  },
  {
    rule: 'KD-01',
    name: 'explicit any',
    file: 'apps/api/src/modules/ping/mutant.ts',
    code: 'export const identity = (value: any) => value;\n',
    expectRule: '@typescript-eslint/no-explicit-any',
  },
  {
    rule: 'KD-01',
    name: 'empty catch',
    file: 'apps/api/src/modules/ping/mutant.ts',
    code: 'export function swallow(run: () => void): void {\n  try {\n    run();\n  } catch {}\n}\n',
    expectRule: 'no-empty',
  },
  {
    rule: 'KD-01',
    name: 'catch with only a comment',
    file: 'apps/shell/src/mutant.ts',
    code: 'export function swallow(run: () => void): void {\n  try {\n    run();\n  } catch {\n    // ignore\n  }\n}\n',
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'VO-04',
    name: 'dangerouslySetInnerHTML',
    file: 'apps/models/src/Mutant.tsx',
    code: 'export function Mutant({ html }: { html: string }) {\n  return <div dangerouslySetInnerHTML={{ __html: html }} />;\n}\n',
    expectRule: '@eslint-react/dom-no-dangerously-set-innerhtml',
  },
  {
    rule: '#554',
    name: 'query key written as a URL',
    file: 'apps/courses/src/Mutant.tsx',
    code: "import type { QueryClient } from '@tanstack/react-query';\nexport const reload = (c: QueryClient) => c.invalidateQueries({ queryKey: ['/api/courses'] });\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: '#554',
    name: 'cached data set under a key written as a URL, in a shared package',
    file: 'packages/remote-kit/src/mutant.ts',
    code: "import type { QueryClient } from '@tanstack/react-query';\nexport const set = (c: QueryClient, id: string) => c.setQueryData([`/api/courses/${id}`], null);\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'DS-01',
    name: 'Redux import',
    file: 'apps/models/src/store.ts',
    code: "import { configureStore } from '@reduxjs/toolkit';\nexport const store = configureStore;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'TS',
    name: 'production code imports the service-kit test helpers (local token issuer)',
    file: 'apps/api/src/modules/ping/mutant.ts',
    code: "import { createTestIssuer } from '@mish/service-kit/testing';\nexport const issuer = createTestIssuer;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'TS',
    name: 'production code imports the service-kit test helpers dynamically',
    file: 'apps/api/src/modules/ping/mutant.ts',
    code: "export const load = () => import('@mish/service-kit/testing');\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'TS',
    name: 'kit source imports its own testing folder relatively',
    file: 'packages/service-kit/src/auth/mutant.ts',
    code: "import { createTestIssuer } from '../testing';\nexport const issuer = createTestIssuer;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'KD-01',
    name: 'catch with only a comment, in a file that also has the test-helper syntax rule',
    file: 'apps/api/src/modules/ping/mutant.ts',
    code: 'export function swallow(run: () => void): void {\n  try {\n    run();\n  } catch {\n    // ignore\n  }\n}\n',
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'DS-01',
    name: 'Redux import is still refused next to the test-helper restriction',
    file: 'apps/api/src/modules/ping/mutant.ts',
    code: "import { configureStore } from '@reduxjs/toolkit';\nexport const store = configureStore;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'MF-01',
    name: '@mish/ui root import (would share the whole design system as one chunk)',
    file: 'apps/models/src/Mutant.tsx',
    code: "import { Button } from '@mish/ui';\nexport const B = Button;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'MF-01',
    name: '@mish/ui internals import',
    file: 'apps/shell/src/Mutant.tsx',
    code: "import { Button } from '@mish/ui/src/primitives/Button/Button';\nexport const B = Button;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'MF-01',
    name: '@mish/ui root import in an app test file',
    file: 'apps/models/src/Mutant.test.tsx',
    code: "import { Button } from '@mish/ui';\nexport const B = Button;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'TS',
    name: 'app production code imports the service-kit test helpers next to the @mish/ui rule',
    file: 'apps/shell/src/Mutant.tsx',
    code: "import { createTestIssuer } from '@mish/service-kit/testing';\nexport const issuer = createTestIssuer;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'DS-01',
    name: 'Redux import still banned in apps next to the @mish/ui rule',
    file: 'apps/shell/src/store.ts',
    code: "import { createStore } from 'redux';\nexport const store = createStore;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'remote imports the server-only grading entry of @mish/quiz-core',
    file: 'apps/quizzes/src/player/Mutant.tsx',
    code: "import { grade } from '@mish/quiz-core/grading';\nexport const g = grade;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'remote imports the server-only attempt entry of @mish/quiz-core',
    file: 'apps/quizzes/src/player/Mutant.tsx',
    code: "import { createAttemptPlan } from '@mish/quiz-core/attempt';\nexport const p = createAttemptPlan;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'remote imports quiz-core grading sources by path',
    file: 'apps/quizzes/src/result/Mutant.tsx',
    code: "import { grade } from '../../../../packages/quiz-core/src/grading/grade.js';\nexport const g = grade;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'remote loads quiz-core grading dynamically',
    file: 'apps/quizzes/src/player/Mutant.tsx',
    code: "export const load = () => import('@mish/quiz-core/grading');\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'S4',
    name: 'the shell imports quiz-core grading',
    file: 'apps/shell/src/Mutant.tsx',
    code: "import { resultView } from '@mish/quiz-core/grading';\nexport const r = resultView;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'a remote test imports quiz-core grading',
    file: 'apps/quizzes/src/player/Mutant.test.tsx',
    code: "import { grade } from '@mish/quiz-core/grading';\nexport const g = grade;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'remote loads quiz-core grading through a template literal (DEVCR-M3-2 NIT-1)',
    file: 'apps/quizzes/src/player/Mutant.tsx',
    code: 'export const load = () => import(`@mish/quiz-core/grading`);\n',
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'S4',
    name: 'remote splices the server entry into a template literal',
    file: 'apps/quizzes/src/player/Mutant.tsx',
    code: "const entry = 'grading';\nexport const load = () => import(`@mish/quiz-core/${entry}`);\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'S4',
    name: 'remote concatenates the quiz-core specifier',
    file: 'apps/quizzes/src/player/Mutant.tsx',
    code: "export const load = () => import('@mish/quiz-core/' + 'grading');\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'S4',
    name: 'a shared frontend package imports quiz-core grading (it would ship inside a remote)',
    file: 'packages/ui/src/Mutant.tsx',
    code: "import { grade } from '@mish/quiz-core/grading';\nexport const g = grade;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'the viewer package loads quiz-core attempt dynamically',
    file: 'packages/3d-viewer/src/scene/mutant.ts',
    code: "export const load = () => import('@mish/quiz-core/attempt');\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'S4',
    name: 'a plain JavaScript file in a remote imports quiz-core grading',
    file: 'apps/quizzes/src/player/mutant.js',
    code: "import { grade } from '@mish/quiz-core/grading';\nexport const g = grade;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'a JSX file in a remote imports quiz-core grading',
    file: 'apps/quizzes/src/player/Mutant.jsx',
    code: "import { grade } from '@mish/quiz-core/grading';\nexport const G = () => <p>{String(grade)}</p>;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'TS',
    name: 'a shared package still may not import the service-kit test helpers next to the S4 rule',
    file: 'packages/ui/src/Mutant.tsx',
    code: "import { createTestIssuer } from '@mish/service-kit/testing';\nexport const issuer = createTestIssuer;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'TS',
    name: 'remote code still may not import the service-kit test helpers next to the S4 rule',
    file: 'apps/quizzes/src/player/Mutant.tsx',
    code: "import { createTestIssuer } from '@mish/service-kit/testing';\nexport const issuer = createTestIssuer;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'KD-01',
    name: 'catch with only a comment in a remote next to the S4 syntax rule',
    file: 'apps/quizzes/src/player/mutant.ts',
    code: 'export function swallow(run: () => void): void {\n  try {\n    run();\n  } catch {\n    // ignore\n  }\n}\n',
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: '#410',
    name: 'a page rule for retry of a generated query hook (a function)',
    file: 'apps/chapters/src/reader/Mutant.tsx',
    code: "declare const useGetChapter: (id: string, o: object) => unknown;\nexport const useQ = () =>\n  useGetChapter('c1', { query: { retry: (count: number) => count < 2 } });\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: '#410',
    name: 'a page rule for retry passed by name (shorthand)',
    file: 'apps/quizzes/src/detail/Mutant.tsx',
    code: "declare const useGetQuiz: (id: string, o: object) => unknown;\nconst retry = (count: number) => count < 2;\nexport const useQ = () => useGetQuiz('q1', { query: { enabled: true, retry } });\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: '#414',
    name: 'remote imports a generated zod entry of @mish/api-client for a contract limit',
    file: 'apps/courses/src/Mutant.tsx',
    code: "import { searchTeachersQueryQMax } from '@mish/api-client/users/zod';\nexport const max = searchTeachersQueryQMax;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: '#414',
    name: 'shell imports a generated zod entry of @mish/api-client',
    file: 'apps/shell/src/Mutant.tsx',
    code: "import * as schemas from '@mish/api-client/chapters/zod';\nexport const all = schemas;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: '#414',
    name: 'remote imports a generated zod entry of @mish/api-client dynamically',
    file: 'apps/courses/src/Mutant.tsx',
    code: "export const load = () => import('@mish/api-client/users/zod');\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: '#410',
    name: 'a retry count on useQuery',
    file: 'apps/models/src/Mutant.tsx',
    code: "import { useQuery } from '@tanstack/react-query';\nexport const useQ = () => useQuery({ queryKey: ['k'], queryFn: () => 1, retry: 2 });\n",
    expectRule: 'no-restricted-syntax',
  }, // #500: tests move to a tests/ folder that mirrors src/. The rules that hold for colocated tests hold there too.
  {
    rule: 'AR-03',
    name: "a module's tests in tests/ import another module's internals",
    file: 'apps/api/tests/modules/other/mutant.test.ts',
    code: "import { PingService } from '../../../src/modules/ping/ping.service';\nexport const service = PingService;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'AR-03',
    name: "a helper in a module's tests/ folder imports another module's internals",
    file: 'apps/api/tests/modules/other/harness.ts',
    code: "import { PingService } from '../../../src/modules/ping/ping.service';\nexport const service = PingService;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'AR-03',
    name: 'an app-level test in tests/ imports module internals',
    file: 'apps/api/tests/mutant.test.ts',
    code: "import { PingModule } from '../src/modules/ping/ping.module';\nexport const imported = PingModule;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'boundaries',
    name: 'a frontend test in tests/ imports backend code',
    file: 'apps/models/tests/Mutant.test.tsx',
    code: "import { PingModule } from '../../api/src/modules/ping';\nexport const imported = PingModule;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'MF-02',
    name: 'a remote test in tests/ imports another remote',
    file: 'apps/chapters/tests/Mutant.test.tsx',
    code: "import ModelsApp from '../../models/src/App';\nexport const Remote = ModelsApp;\n",
    expectRule: 'boundaries/dependencies',
  },
  {
    rule: 'MF-01',
    name: '@mish/ui root import in a test helper under tests/',
    file: 'apps/models/tests/render.tsx',
    code: "import { Button } from '@mish/ui';\nexport const B = Button;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'a remote test helper under tests/ imports quiz-core grading',
    file: 'apps/quizzes/tests/player/fixtures.ts',
    code: "import { grade } from '@mish/quiz-core/grading';\nexport const g = grade;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'S4',
    name: 'a remote test under tests/ loads quiz-core grading dynamically',
    file: 'apps/quizzes/tests/player/Mutant.test.tsx',
    code: "export const load = () => import('@mish/quiz-core/grading');\n",
    expectRule: 'no-restricted-syntax',
  },
  {
    rule: 'KD-01',
    name: 'explicit any in a test helper under tests/',
    file: 'packages/ui/tests/setup.ts',
    code: 'export const identity = (value: any) => value;\n',
    expectRule: '@typescript-eslint/no-explicit-any',
  },
  // TS-09: production code never imports test code, in each block that sets no-restricted-imports for it.
  ...[
    ['apps/api/src/modules/courses/mutant.ts', '../../../tests/modules/chapters/harness'],
    ['apps/chapters/src/reader/mutant.ts', '../../tests/render'],
    ['apps/shell/src/Mutant.tsx', '../tests/auth'],
    ['packages/ui/src/primitives/Button/mutant.ts', '../../../tests/a11y'],
    ['packages/quiz-core/src/grading/mutant.ts', '../../tests/fixtures'],
    ['packages/service-kit/src/auth/mutant.ts', '../../tests/auth/issuer'],
    ['tools/mf-config/src/mutant.ts', '../tests'],
  ].map(([file, from]): Mutant => ({
    rule: 'TS-09',
    name: `production code imports a tests/ folder (${from})`,
    file: file ?? '',
    code: `import { helper } from '${from ?? ''}';\nexport const h = helper;\n`,
    expectRule: 'no-restricted-imports',
  })),
  {
    rule: 'S4',
    name: 'a production folder named tests inside src/ is not test code',
    file: 'apps/quizzes/src/tests/Mutant.tsx',
    code: "import { grade } from '@mish/quiz-core/grading';\nexport const g = grade;\n",
    expectRule: 'no-restricted-imports',
  },
  {
    rule: 'FE-06',
    name: 'literal text in a production folder named tests inside src/',
    file: 'apps/models/src/tests/Mutant.tsx',
    code: 'export function Mutant() {\n  return <p>Modely</p>;\n}\n',
    expectRule: 'i18next/no-literal-string',
  },
  {
    rule: '#841',
    name: 'a storage read outside try',
    file: 'apps/shell/src/mutant.ts',
    code: "export const theme = () => window.localStorage.getItem('t');\n",
    expectRule: 'mish/guarded-storage',
  },
  {
    rule: '#841',
    name: 'a bare sessionStorage in a package',
    file: 'packages/auth/src/mutant.ts',
    code: 'export const clear = () => sessionStorage.clear();\n',
    expectRule: 'mish/guarded-storage',
  },
  {
    rule: '#841',
    name: 'indexedDB as a default parameter',
    file: 'packages/ui/src/mutant.ts',
    code: "export const open = (factory = indexedDB) => factory.open('a');\n",
    expectRule: 'mish/guarded-storage',
  },
  {
    rule: '#841',
    name: 'a function declared in a try, run later',
    file: 'apps/models/src/mutant.ts',
    code: 'export function later(): () => number {\n  try {\n    return () => localStorage.length;\n  } catch (error) {\n    throw error;\n  }\n}\n',
    expectRule: 'mish/guarded-storage',
  },
  {
    rule: '#841',
    name: 'a storage read by a name in brackets',
    file: 'apps/shell/src/mutant.ts',
    code: "export const theme = () => window['localStorage'].getItem('t');\n",
    expectRule: 'mish/guarded-storage',
  },
  {
    rule: '#841',
    name: 'a storage taken out of window',
    file: 'apps/shell/src/mutant.ts',
    code: 'const { localStorage: store } = window;\nexport const size = () => store.length;\n',
    expectRule: 'mish/guarded-storage',
  },
  {
    rule: '#841',
    name: 'a storage taken out of window by a default value',
    file: 'packages/auth/src/mutant.ts',
    code: 'export const size = ({ sessionStorage } = window) => sessionStorage.length;\n',
    expectRule: 'mish/guarded-storage',
  },
  {
    rule: '#841',
    name: 'a storage assigned out of window',
    file: 'apps/shell/src/mutant.ts',
    code: 'let store: Storage;\nexport const size = () => {\n  ({ localStorage: store } = window);\n  return store.length;\n};\n',
    expectRule: 'mish/guarded-storage',
  },
];

describe('ESLint guards fire on mutants', () => {
  it.each(mutants)('$rule: $name ($file)', async ({ file, code, expectRule }) => {
    const result = await lint(file, code);
    expect(ruleIds(result)).toContain(expectRule);
  });
});

describe('ESLint guards accept the allowed form (controls)', () => {
  it('AR-03: import through the module public API', async () => {
    const result = await lint(
      'apps/api/src/modules/other/other.service.ts',
      "import { PingService } from '../ping';\nexport const service = PingService;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('TS: a test file may import the service-kit test helpers', async () => {
    const result = await lint(
      'apps/api/src/modules/ping/mutant.test.ts',
      "import { createTestIssuer } from '@mish/service-kit/testing';\nexport const issuer = createTestIssuer;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('TS: a kit test may import its testing folder relatively', async () => {
    const result = await lint(
      'packages/service-kit/src/auth/mutant.test.ts',
      "import { createTestIssuer } from '../testing';\nexport const issuer = createTestIssuer;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('TS + MF-01: an app test may import the service-kit test helpers next to the @mish/ui rule', async () => {
    const result = await lint(
      'apps/api/src/modules/ping/mutant.test.ts',
      "import { createTestIssuer } from '@mish/service-kit/testing';\nexport const issuer = createTestIssuer;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('S4: the API grades with @mish/quiz-core/grading and /attempt', async () => {
    const result = await lint(
      'apps/api/src/modules/assessment/mutant.ts',
      "import { grade } from '@mish/quiz-core/grading';\nimport { createAttemptPlan } from '@mish/quiz-core/attempt';\nexport const g = [grade, createAttemptPlan];\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('S4: a remote uses the shared validation of @mish/quiz-core', async () => {
    const result = await lint(
      'apps/quizzes/src/editor/Mutant.tsx',
      "import { validateQuiz } from '@mish/quiz-core';\nexport const v = validateQuiz;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('S4: quiz-core itself may import its grading entry (outside the frontend S4 scope)', async () => {
    const result = await lint(
      'packages/quiz-core/src/result/mutant.ts',
      "import { grade } from '../grading/index.js';\nexport const g = grade;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('S4: a template-literal import of something else stays allowed in a remote and a package', async () => {
    for (const file of ['apps/quizzes/src/player/Mutant.tsx', 'packages/ui/src/Mutant.tsx']) {
      const result = await lint(
        file,
        "const lang = 'cs';\nexport const load = () => import(`./locales/${lang}.json`);\n",
      );
      expect(result.messages).toEqual([]);
    }
  });

  it('#414: a remote takes the limit from @mish/api-client and its hooks from the module entry; a test may use zod', async () => {
    const result = await lint(
      'apps/courses/src/Mutant.tsx',
      "import { MAX_USER_QUERY } from '@mish/api-client';\nimport { useSearchTeachers } from '@mish/api-client/users';\nexport const both = [MAX_USER_QUERY, useSearchTeachers];\n",
    );
    expect(result.messages).toEqual([]);
    const test = await lint(
      'apps/courses/src/Mutant.test.tsx',
      "import { searchTeachersQueryQMax } from '@mish/api-client/users/zod';\nexport const max = searchTeachersQueryQMax;\n",
    );
    expect(test.messages).toEqual([]);
  });

  it('MF-01: a component from its @mish/ui entry point', async () => {
    const result = await lint(
      'apps/models/src/Mutant.tsx',
      "import { Button } from '@mish/ui/button';\nexport const B = Button;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('#410: a page may switch retries off; a retry action that is not a query option is not concerned', async () => {
    const result = await lint(
      'apps/chapters/src/reader/Mutant.tsx',
      "declare const useGetChapter: (id: string, o: object) => unknown;\nexport const useQ = () => useGetChapter('c1', { query: { retry: false } });\nexport const block = { status: 'error', retry: () => undefined };\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('MF-02: a remote imports its own files', async () => {
    const result = await lint(
      'apps/models/src/Mutant.tsx',
      "import ModelsApp from './App';\nexport const Own = ModelsApp;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it("#500 AR-03: a module's tests in tests/ import their own module's internals, like colocated tests", async () => {
    for (const file of ['apps/api/tests/modules/ping/mutant.test.ts', 'apps/api/tests/modules/ping/harness.ts']) {
      const result = await lint(
        file,
        "import { PingService } from '../../../src/modules/ping/ping.service';\nexport const service = PingService;\n",
      );
      expect(result.messages).toEqual([]);
    }
  });

  it("#500 AR-03: a module's tests in tests/ import another module through its public API", async () => {
    const result = await lint(
      'apps/api/tests/modules/other/mutant.test.ts',
      "import { PingService } from '../../../src/modules/ping';\nexport const service = PingService;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('#500 TS: test helpers under tests/ (any file name) may import the service-kit test helpers', async () => {
    for (const file of [
      'apps/api/tests/modules/ping/harness.ts',
      'apps/shell/tests/auth.tsx',
      'packages/auth/tests/fake-jwt.ts',
    ]) {
      const result = await lint(
        file,
        "import { createTestIssuer } from '@mish/service-kit/testing';\nexport const issuer = createTestIssuer;\n",
      );
      expect(result.messages).toEqual([]);
    }
  });

  it('#500 TS-09: the e2e suite is test code; it may reuse a test fixture of the API from its tests/ folder', async () => {
    const result = await lint(
      'e2e/fixtures/moodle/mutant.ts',
      "import { buildZip } from '../../../apps/api/tests/modules/chapters/import/zip.fixture';\nexport const zip = buildZip;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('#500 TS: kit tests under tests/ may import the kit testing folder relatively', async () => {
    const result = await lint(
      'packages/service-kit/tests/auth/mutant.test.ts',
      "import { createTestIssuer } from '../../src/testing';\nexport const issuer = createTestIssuer;\n",
    );
    expect(result.messages).toEqual([]);
  });

  it('TS-09: tests import the code under test from src/ and helpers from tests/', async () => {
    for (const [file, code] of [
      [
        'apps/chapters/tests/App.test.tsx',
        "import App from '../src/App';\nimport { render } from './render';\nexport const both = [App, render];\n",
      ],
      [
        'apps/chapters/src/reader/Mutant.test.tsx',
        "import { render } from '../../tests/render';\nexport const r = render;\n",
      ],
    ] as const) {
      expect((await lint(file, code)).messages).toEqual([]);
    }
  });

  it('#500 FE-06: a test helper under tests/ may render literal text', async () => {
    const result = await lint(
      'apps/models/tests/render.tsx',
      'export function Probe() {\n  return <p aria-label="Sonda">Modely</p>;\n}\n',
    );
    expect(result.messages).toEqual([]);
  });

  it('FE-06: text from a message catalogue, not a literal', async () => {
    const result = await lint(
      'apps/models/src/Mutant.tsx',
      'const t = (key: string) => key;\nexport function Mutant() {\n  return <p className="x">{t(\'models.title\')}</p>;\n}\n',
    );
    expect(result.messages).toEqual([]);
  });

  it('#841: a storage read in a try, and a property that only shares the name', async () => {
    const result = await lint(
      'apps/models/src/mutant.ts',
      'export function read(options: { localStorage: string }) {\n  try {\n    return window.localStorage.getItem(options.localStorage);\n  } catch (error) {\n    console.warn(error);\n    return null;\n  }\n}\n',
    );
    expect(result.messages).toEqual([]);
  });

  it('#883: a storage taken out of window in a try, and other properties of window', async () => {
    const result = await lint(
      'apps/models/src/mutant.ts',
      "export function read(key: 'name') {\n  const { innerWidth } = window;\n  try {\n    const { localStorage } = window;\n    return window['localStorage'].length + localStorage.length + innerWidth + window[key].length;\n  } catch (error) {\n    console.warn(error);\n    return 0;\n  }\n}\n",
    );
    expect(result.messages).toEqual([]);
  });
});

// `turbo run lint` covers the packages only.
// #534: a deprecated API. The paths are real files of each kind of workspace; only their text is replaced.
it.each([
  'apps/chapters/src/reader/NextInCourse.tsx',
  'apps/api/src/modules/users/user.ts',
  'packages/access/src/AccessForm.tsx',
  'tools/guards/src/repo.ts',
  'e2e/playwright.config.ts',
])(
  '#534: a call of a deprecated API is reported (%s)',
  async (file) => {
    const code = '/** @deprecated */\nfunction old(): number {\n  return 1;\n}\nexport const value = old();\n';
    expect(ruleIds(await lint(file, code, typed))).toContain('@typescript-eslint/no-deprecated');
  },
  60_000,
);

it('#534: a deprecated key of an Rsbuild config is reported', async () => {
  const code =
    "import { defineConfig, type RsbuildConfig } from '@rsbuild/core';\n" +
    "export default defineConfig({ performance: { chunkSplit: { strategy: 'all-in-one' } } } satisfies RsbuildConfig);\n";
  expect(ruleIds(await lint('apps/chapters/rsbuild.config.ts', code, typed))).toContain(
    '@typescript-eslint/no-deprecated',
  );
}, 60_000);

// #532: a failed promise is seen. Typed rules again, so real files of each side.
const promiseRules = (result: ESLint.LintResult) => ruleIds(result).filter((id) => id?.includes('promises'));
const load = 'async function load(): Promise<void> {\n  await Promise.resolve();\n}\n';

it.each(['apps/chapters/src/reader/NextInCourse.tsx', 'apps/api/src/modules/users/user.ts'])(
  '#532: a floating and a misused promise are reported (%s)',
  async (file) => {
    const code = `${load}load();\nsetTimeout(load, 1);\nexport const value = 1;\n`;
    expect(promiseRules(await lint(file, code, typed))).toEqual([
      '@typescript-eslint/no-floating-promises',
      '@typescript-eslint/no-misused-promises',
    ]);
  },
  60_000,
);

it('#532: `void` says "not awaited" in the frontend', async () => {
  const code = `${load}void load();\nexport const value = 1;\n`;
  expect(promiseRules(await lint('apps/chapters/src/reader/NextInCourse.tsx', code, typed))).toEqual([]);
}, 60_000);

it.each([
  'apps/api/src/modules/users/user.ts',
  'packages/service-kit/src/async/async-kit.ts',
  'apps/models/src/form/areaColors.worker.ts',
])(
  '#532: `void` is not enough in the backend and in a web worker, a `.catch` is (%s)',
  async (file) => {
    const voided = `${load}void load();\nexport const value = 1;\n`;
    expect(promiseRules(await lint(file, voided, typed))).toEqual(['@typescript-eslint/no-floating-promises']);
    const caught = `${load}load().catch((error: unknown) => {\n  console.warn(error);\n});\nexport const value = 1;\n`;
    expect(promiseRules(await lint(file, caught, typed))).toEqual([]);
  },
  60_000,
);

// #532: the rejection handler that drops the error (KD-01).
const promise = 'declare const p: Promise<number>;\ndeclare const noop: () => void;\n';
const dropped = async (file: string, handled: string) =>
  ruleIds(await lint(file, `${promise}export const value = ${handled};\n`)).filter(
    (id) => id === 'mish/no-dropped-rejection',
  );

it.each([
  'p.catch(() => undefined)',
  'p.catch(() => {})',
  'p.catch(() => null)',
  'p.catch(() => void 0)',
  'p.catch(() => {\n  // a comment is not an answer\n})',
  'p.catch(function () {\n  return;\n})',
  'p.catch((_error: unknown) => 0)',
  'p.catch(noop)',
  'p.then(String, () => undefined)',
  'p.catch(() => {\n  ;\n})',
  'p.catch((error: unknown) => {\n  void error;\n})',
  "p['catch'](() => undefined)",
])('#532: a dropped rejection is reported: %s', async (handled) => {
  for (const file of ['apps/chapters/src/mutant.ts', 'apps/api/src/mutant.ts', 'packages/ui/src/mutant.ts']) {
    expect(await dropped(file, handled)).toHaveLength(1);
  }
});

it.each([
  'p.catch((error: unknown) => console.warn(error))',
  'p.catch(() => false)',
  "p.catch(() => {\n  console.warn('not loaded');\n})",
  'p.then(() => undefined)',
  'p.then(String, undefined)',
  "p.catch((_error: unknown) => {\n  throw new Error('not loaded');\n})",
  "p.catch((_error: unknown) => Promise.reject(new Error('not loaded')))",
  '// eslint-disable-next-line mish/no-dropped-rejection -- why it is safe\np.catch(() => undefined)',
])('#532: a handled or explained rejection passes: %s', async (handled) => {
  expect(await dropped('apps/chapters/src/mutant.ts', handled)).toEqual([]);
});

it('#532: a dropped rejection is reported in a .cjs file', async () => {
  const code = "module.exports = (db) => db.createCollection('a').catch(() => undefined);\n";
  expect(ruleIds(await lint('apps/api/migrations/mutant.cjs', code))).toContain('mish/no-dropped-rejection');
});

it('#532: tests may drop a rejection', async () => {
  expect(await dropped('apps/chapters/tests/mutant.test.ts', 'p.catch(() => undefined)')).toEqual([]);
});

it('#883: the scripts outside the packages pass the linter', async () => {
  const results = await eslint.lintFiles([inRepo('scripts'), inRepo('perf')]);
  const problems = results.flatMap(({ filePath, messages }) => messages.map((m) => `${filePath}: ${m.message}`));
  expect(problems).toEqual([]);
  expect(results.map(({ filePath }) => filePath)).toContain(inRepo('perf/smoke.js'));
}, 60_000);
