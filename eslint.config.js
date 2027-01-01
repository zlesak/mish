// One flat config for the whole monorepo. Packages run `eslint .` and ESLint finds this file upwards.
// Rule IDs in comments point to docs/development-guidelines.md. Mutants proving each rule fires live in tools/guards.
import fs from 'node:fs';
import path from 'node:path';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import boundaries from 'eslint-plugin-boundaries';
import i18next from 'eslint-plugin-i18next';
import eslintReact from '@eslint-react/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
// The two core rules are run inside mish/function-limits, so their counting stays ESLint's own.
import { builtinRules } from 'eslint/use-at-your-own-risk';

const root = import.meta.dirname;
// Where the type-aware rules run; a virtual file (tools/guards mutants) is in no tsconfig and must stay outside.
const typedFiles = ['{apps,packages,tools}/*/**/*.{ts,tsx,mts}', 'e2e/**/*.ts'];
const untypedFiles = [
  '**/.storybook/{main,preview,test-runner}.{ts,tsx}',
  'e2e/fixtures/models/make-fixtures.ts',
  'e2e/scripts/capture-stage-poster.ts',
];
const frontendFiles = ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}'];
// Backend code (NestJS) is not React: no hook/JSX rules there.
const backendFiles = ['apps/api/**', 'packages/service-kit/**'];
// FE-06: JSX attributes that end up in front of the user (or a screen reader).
const visibleAttributes =
  '^(aria-label|aria-description|aria-placeholder|aria-roledescription|aria-valuetext|alt|title|placeholder|label|caption|description|heading|message|text|tooltip|[a-z]+Text|[a-z]+Label)$';

// DS-01: server data via TanStack Query; no Redux or other global stores.
const bannedStores = ['redux', 'react-redux', '@reduxjs/*', 'mobx', 'mobx-*', 'recoil', 'zustand', 'jotai', 'valtio'];

const bannedStoresPattern = {
  group: bannedStores,
  message: 'DS-01: server data via TanStack Query; no Redux or global store.',
};

// KD-01: a catch block with only a comment is still a silent catch (no-empty accepts it).
const silentCatch = {
  selector: 'CatchClause > BlockStatement[body.length=0]',
  message: 'KD-01: no silent catch; log the error, convert it to a Result, or rethrow.',
};
const testingMessage =
  'Test helpers (@mish/service-kit/testing) only in tests: *.test.ts / *.spec.ts files and tests/ folders.';
const testingImportPattern = { group: ['@mish/service-kit/testing'], message: testingMessage };
// #500 (TS-09): tests live in a workspace's tests/ folder next to src/, mirroring it; its helpers and fixtures are test
// code too, whatever their file name. Only the workspace-level folder counts (a `tests` folder inside src/ is production
// code). *.test.* and *.spec.* files outside tests/ (scripts/, e2e/lib) and the whole e2e suite (its fixtures reuse the
// API's test fixtures) are test code as well.
const testsFolders = '{apps,packages,tools}/*/tests/**';
const testFiles = [
  '**/*.test.{ts,tsx}',
  '**/*.spec.{ts,tsx}',
  testsFolders,
  'e2e/**',
  'packages/service-kit/src/testing/**',
];
const appTestFiles = ['apps/**/*.test.{ts,tsx}', 'apps/**/*.spec.{ts,tsx}', 'apps/*/tests/**'];
// TS-09: production code never imports test code (a helper in tests/ may use the local token issuer of
// @mish/service-kit/testing, which signs anything). Relative imports into a tests/ folder, at any depth.
const testsFolderPattern = {
  group: ['**/tests', '**/tests/**'],
  message: 'TS-09: production code must not import from a tests/ folder; move what both need into src/.',
};
const testOnlyPatterns = [testingImportPattern, testsFolderPattern];
// MF-01 / #19: apps import @mish/ui one component per entry point (`@mish/ui/button`), each shared separately, so a
// route downloads only what it renders. The bare package and its internals are not entry points.
const uiEntryMessage =
  'MF-01: import a component from its own @mish/ui entry point (e.g. @mish/ui/button), never the package root or src.';
const uiEntryPaths = [{ name: '@mish/ui', message: uiEntryMessage }];
const uiInternalsPattern = { group: ['@mish/ui/src/*', '@mish/ui/src'], message: uiEntryMessage };
// S4 (ADR 0006): scoring and the answer key stay on the server. The shell and the remotes never import the server-only
// entries of @mish/quiz-core (grading, attempt; result is grading's), statically or dynamically, by name or by path.
const quizServerMessage =
  'S4: @mish/quiz-core/grading and /attempt are server-only; the frontend never grades and never holds the key.';
const quizServerRegex = 'quiz-core/(src/|dist/)?(grading|attempt|result)(/|\\.|$)';
const quizServerPattern = { regex: quizServerRegex, message: quizServerMessage };
const quizServerSelector = quizServerRegex.replaceAll('/', '\\/');
// Dynamic imports: a literal path, a template literal and a string concatenation (DEVCR-M3-2 NIT-1: `import(\`…\`)`
// was not caught). A template or a concatenation whose literal text contains `quiz-core` counts, also when the entry
// name is spliced in from a variable – the frontend has no reason to build a quiz-core specifier at run time.
// Deliberate obfuscation (`quiz-${'core'}`, the path split across literals, a declared `require`) is out of reach of
// this rule (DEVCR-M3-12 NIT-1: code review catches it; a check of the built remote's modules is v1.1).
const quizServerDynamic = [
  { selector: `ImportExpression[source.value=/${quizServerSelector}/]`, message: quizServerMessage },
  {
    selector: 'ImportExpression > TemplateLiteral > TemplateElement[value.raw=/quiz-core/]',
    message: quizServerMessage,
  },
  { selector: 'ImportExpression > BinaryExpression Literal[value=/quiz-core/]', message: quizServerMessage },
];
const testingDynamic = { selector: 'ImportExpression[source.value=/service-kit\\/testing/]', message: testingMessage };
// Where S4 applies: every source a bundler can take into the shell or a remote, not only TypeScript (DEVCR-M3-2 NIT-1).
const s4Sources = '{ts,tsx,mts,cts,js,jsx,mjs,cjs}';
const apiFiles = ['apps/api/**'];
// #414, #419: the shell and the remotes take contract limits from @mish/api-client (MAX_SEARCH_TEXT, MAX_CONTENT_QUERY,
// MAX_USER_QUERY: one name per limit, pinned to the contract by query-length.test.ts), not from the generated zod
// entries. Static and dynamic imports; tests may use them.
const apiZodMessage =
  '#414: take a contract limit from @mish/api-client (e.g. MAX_USER_QUERY), not a generated zod entry.';
const apiZodPattern = { group: ['@mish/api-client/*/zod'], message: apiZodMessage };
const apiZodDynamic = {
  selector: 'ImportExpression[source.value=/^@mish\\/api-client\\/[^/]+\\/zod$/]',
  message: apiZodMessage,
};
// #410: a query's `retry` is the shell QueryClient's default (`retryUnlessRefused` from @mish/api-client: no retry of a
// 4xx but 408/429, a 401 included). A page may only switch retries off (`retry: false`); its own rule (a function or a
// count) would replace the default and could retry a 401 again, reopening a dismissed re-login dialog.
const queryRetryMessage =
  '#410: a query retries by the shell default (retryUnlessRefused); a page may only set `retry: false`.';
const queryRetry = [
  {
    selector: "Property[key.name='query'] > ObjectExpression > Property[key.name='retry']:not([value.value=false])",
    message: queryRetryMessage,
  },
  {
    selector:
      "CallExpression[callee.name=/^(use(Suspense)?(Infinite)?Quer(y|ies)|(infinite)?[qQ]ueryOptions)$/] ObjectExpression > Property[key.name='retry']:not([value.value=false])",
    message: queryRetryMessage,
  },
];

// #554: a query key of the API comes from the generated get…QueryKey helpers of @mish/api-client (or the area's helper
// built on them): a key written as a URL goes on matching nothing once the URL changes.
const queryKeyMessage = '#554: take the query key from @mish/api-client (get…QueryKey), do not write the URL.';
const writtenQueryKey = [
  "Property[key.name='queryKey'] > ArrayExpression",
  'CallExpression[callee.property.name=/(Queries|Query(Data|State)?)$/] > ArrayExpression',
]
  .flatMap((holder) => [
    `${holder} > Literal[value=/^\\/api\\//]`,
    `${holder} > TemplateLiteral > TemplateElement[value.raw=/^\\/api\\//]`,
  ])
  .map((selector) => ({ selector, message: queryKeyMessage }));

// #841: where the browser forbids site data, reading a store throws (the getter on `window` itself) and an application
// that does it at start-up stays empty. Read it inside a `try` of the same function, or through `browserStorage` of
// @mish/auth.
const STORES = ['localStorage', 'sessionStorage', 'indexedDB'];
const guardedStorage = {
  meta: {
    messages: {
      unguarded: '#841: reading {{name}} throws where site data is forbidden; use browserStorage() or try/catch.',
    },
  },
  create(context) {
    const inTry = (node) => {
      for (let n = node; n.parent; n = n.parent) {
        if (/Function/.test(n.type)) return false;
        if (n.parent.type === 'TryStatement' && n.parent.block === n && n.parent.handler) return true;
      }
      return false;
    };
    const check = (node, name = node.name) => {
      if (STORES.includes(name) && !inTry(node)) context.report({ node, messageId: 'unguarded', data: { name } });
    };
    // The name a property is read by: `x.name`, `x['name']` or x[`name`]; undefined when it is computed at run time.
    const nameOf = ({ computed }, key) => {
      if (!computed && key.type === 'Identifier') return key.name;
      return key.type === 'TemplateLiteral' && key.expressions.length === 0 ? key.quasis[0].value.cooked : key.value;
    };
    const isWindow = (node) => node?.type === 'Identifier' && /^(window|globalThis|self)$/.test(node.name);
    return {
      MemberExpression(node) {
        if (isWindow(node.object)) check(node.property, nameOf(node, node.property));
      },
      // `const { localStorage } = window`, also as an assignment or a default value.
      ObjectPattern(node) {
        const { init, right } = node.parent;
        if (!isWindow(init ?? right)) return;
        for (const p of node.properties) if (p.type === 'Property') check(p.key, nameOf(p, p.key));
      },
      'Program:exit'(program) {
        const scope = context.sourceCode.getScope(program);
        const references = [...scope.through, ...STORES.flatMap((name) => scope.set.get(name)?.references ?? [])];
        for (const { identifier } of new Set(references)) {
          if (!identifier.parent.type.startsWith('TS')) check(identifier);
        }
      },
    };
  },
};

// KD-01 in promise chains: `.catch(() => undefined)` is the same silent catch as `catch {}`. Reported: a rejection
// handler (of `.catch`, or the second one of `.then`) that does nothing (empty body, `undefined`, `null`, `noop`) or
// takes the error and never reads it (`void error` is not reading it). A handler that rethrows, or reacts (shows a message, sets a state, returns a fallback value)
// without a parameter is not reported. A drop that is safe says why on the line above:
// `// eslint-disable-next-line mish/no-dropped-rejection -- reason`.
const noDroppedRejection = {
  meta: {
    messages: {
      dropped: 'KD-01: the rejection is dropped; log or show it, or say why it is safe in an eslint-disable comment.',
    },
  },
  create(context) {
    const nothing = (node) =>
      !node ||
      (node.type === 'Literal' && node.value === null) ||
      (node.type === 'Identifier' && node.name === 'undefined') ||
      (node.type === 'UnaryExpression' &&
        node.operator === 'void' &&
        ['Literal', 'Identifier'].includes(node.argument.type));
    const doesNothing = (s) =>
      s.type === 'EmptyStatement' ||
      (s.type === 'ReturnStatement' && nothing(s.argument)) ||
      (s.type === 'ExpressionStatement' && nothing(s.expression));
    // `throw` or `Promise.reject(…)` of the handler itself (not of a function inside it): the rejection goes on.
    const rethrows = (node) => {
      if (!node || typeof node.type !== 'string' || /Function/.test(node.type)) return false;
      if (node.type === 'ThrowStatement') return true;
      const { callee } = node;
      if (callee?.object?.name === 'Promise' && callee.property.name === 'reject') return true;
      return Object.entries(node).some(([key, child]) => key !== 'parent' && [child].flat().some(rethrows));
    };
    const drops = (handler) => {
      // `undefined` is not listed: `.then(ok, undefined)` passes the rejection on.
      if (handler.type === 'Identifier') return /^noop$/i.test(handler.name);
      if (handler.type === 'MemberExpression') return handler.property.name === 'noop';
      if (handler.type !== 'ArrowFunctionExpression' && handler.type !== 'FunctionExpression') return false;
      const { body } = handler;
      if (rethrows(body)) return false;
      const [param] = handler.params;
      if (param?.type === 'Identifier') {
        const variable = context.sourceCode.getDeclaredVariables(handler).find((v) => v.name === param.name);
        return variable.references.every(({ identifier }) => identifier.parent.operator === 'void');
      }
      return body.type === 'BlockStatement' ? body.body.every(doesNothing) : nothing(body);
    };
    return {
      CallExpression({ callee, arguments: args }) {
        if (callee.type !== 'MemberExpression') return;
        // `p.catch`, `p['catch']`
        const method = callee.computed ? callee.property.value : callee.property.name;
        const handler = method === 'catch' ? args[0] : method === 'then' ? args[1] : undefined;
        if (handler && drops(handler)) context.report({ node: handler, messageId: 'dropped' });
      },
    };
  },
};

// AR-06 (#533): no function grows past the limits below. `function-limits.txt` of a workspace lists the functions that
// were longer or more complex when the limits came, one `file: name: metric value` per line: a listed function may not
// grow, and a smaller one must be written down (`pnpm lint:limits`), so the lists only shrink. A lasting entry ends with
// `stays: <reason>` and is held to its number the same way. An entry has no line number; a name is the chain of the
// enclosing functions and classes, and functions of one name are matched by size. Blank lines and comments are not
// counted, and a whole `switch` is one branch (the `modified` variant).
const FUNCTION_LIMITS = {
  // React components (PascalCase in a .tsx) and hooks (useX). JSX is long but flat, hence more lines.
  react: { lines: 150, complexity: 20 },
  other: { lines: 100, complexity: 20 },
};
const LIMITS_FILE = 'function-limits.txt';
const RUN_LIMITS = 'Run `pnpm lint:limits` in the root of the repository and commit the changed list.';
const limitsCache = new Map();
// The list is read again when it changes, so a long-running editor sees an update.
const readLimits = (file) => {
  const changed = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  if (changed === undefined) return '';
  if (limitsCache.get(file)?.changed !== changed) {
    limitsCache.set(file, { changed, text: fs.readFileSync(file, 'utf8') });
  }
  return limitsCache.get(file).text;
};
const keyName = (key) => (key.type === 'PrivateIdentifier' ? `#${key.name}` : String(key.name ?? key.value ?? '[]'));
// The name of a function or class by where it stands; undefined for a node that only passes its name on.
const ownName = (node) => {
  if (node.id?.type === 'Identifier' && /^(Function|Class)/.test(node.type)) return node.id.name;
  let value = node;
  // `const X = memo(forwardRef(function () {}))`, `const save = useCallback(() => {}, [])`: the variable names it.
  const wrapper = /^(memo|forwardRef|useCallback|useMemo)$/;
  while (
    value.parent.type === 'CallExpression' &&
    value.parent.arguments[0] === value &&
    wrapper.test(value.parent.callee.name ?? value.parent.callee.property?.name)
  ) {
    value = value.parent;
  }
  const { parent } = value;
  if (parent.type === 'VariableDeclarator' && parent.id.type === 'Identifier') return parent.id.name;
  if (/^(Property|MethodDefinition|PropertyDefinition|AccessorProperty)$/.test(node.parent.type)) {
    return keyName(node.parent.key);
  }
  if (node.parent.type === 'AssignmentExpression') return keyName(node.parent.left.property ?? node.parent.left);
  if (node.parent.type === 'JSXExpressionContainer') return String(node.parent.parent.name?.name ?? 'children');
  if (node.parent.type === 'CallExpression') {
    const { callee } = node.parent;
    if (callee === node) return 'IIFE';
    return callee.type === 'MemberExpression' ? `.${keyName(callee.property)}()` : `${callee.name ?? ''}()`;
  }
  if (node.parent.type === 'ReturnStatement') return 'return';
  return node.parent.type === 'ExportDefaultDeclaration' ? 'default' : 'anonymous';
};
const functionName = (node) => {
  const names = [ownName(node)];
  for (let n = node.parent; n.parent; n = n.parent) {
    if (/^(Function|ArrowFunction|Class)(Declaration|Expression)$/.test(n.type)) names.unshift(ownName(n));
  }
  return names.join(' > ');
};
const functionLimits = {
  meta: {
    schema: [
      {
        type: 'object',
        // `baseline`: the text of a list, instead of the workspace's file (tools/guards).
        properties: { baseline: { type: 'string' } },
        additionalProperties: false,
      },
    ],
    messages: {
      over: '{{name}}: {{value}} {{unit}}, the limit is {{limit}}. Split it into smaller functions (AR-06). If it is a listed function that you only renamed or moved: run `pnpm lint:limits` in the root of the repository. A flat switch or table that splitting would not make clearer may get a lasting line by hand (CONTRIBUTING.md).',
      grown:
        '{{name}} has grown to {{value}} {{unit}} (listed with {{listed}}). Move the new code out of it (AR-06); `pnpm lint:limits` never raises a number.',
      shrunk: `{{name}} is down to {{value}} {{unit}} (listed with {{listed}}). ${RUN_LIMITS}`,
      gone: `{{name}} is listed with {{listed}} {{unit}} and is no longer over the limit. ${RUN_LIMITS}`,
      reason:
        '{{name}}: after the number, its line in function-limits.txt holds either nothing or `stays: ` and the reason.',
      measured: '{{entry}}',
    },
  },
  create(context) {
    const [workspaceKind, workspace, ...rest] = path.relative(root, context.filename).split(path.sep);
    const file = rest.join('/');
    const { baseline } = context.options[0] ?? {};
    const found = [];
    const run = (metric, id, option) =>
      builtinRules.get(id).create({
        sourceCode: context.sourceCode,
        options: [option],
        report: ({ node, data }) => {
          // max-lines-per-function reports a method, complexity its function.
          const fn = /^(Property|MethodDefinition)$/.test(node.type) ? node.value : node;
          const name = functionName(fn);
          const own = name.split(' > ').at(-1);
          const react = /^use[A-Z0-9]\w*$/.test(own) || (/^[A-Z]\w*[a-z]/.test(own) && file.endsWith('.tsx'));
          const limit = FUNCTION_LIMITS[react ? 'react' : 'other'][metric];
          const value = data.lineCount ?? data.complexity;
          // `pnpm lint:limits` needs the others too: an entry moves only when its function is not in the file any more.
          if (value > limit || context.settings.mishMeasureFunctions)
            found.push({ node: fn, name, metric, value, limit });
        },
      });
    const lines = run('lines', 'max-lines-per-function', {
      max: 0,
      skipBlankLines: true,
      skipComments: true,
      IIFEs: true,
    });
    return {
      ...lines,
      ...run('complexity', 'complexity', { max: 0, variant: 'modified' }),
      'Program:exit'(program) {
        const head = (node) =>
          context.sourceCode.getFirstToken(node.parent.type === 'MethodDefinition' ? node.parent : node).loc;
        // `pnpm lint:limits` asks for every function and whether it is over its limit.
        if (context.settings.mishMeasureFunctions) {
          for (const { node, name, metric, value, limit } of found) {
            const entry = JSON.stringify([`${workspaceKind}/${workspace}`, file, name, metric, value, value <= limit]);
            context.report({ loc: head(node), messageId: 'measured', data: { entry } });
          }
          return;
        }
        const listed = new Map();
        const list = baseline ?? readLimits(path.join(root, workspaceKind, workspace, LIMITS_FILE));
        for (const line of list.split(/\r?\n/)) {
          const [, inFile, name, metric, value, tail] =
            /^(.+?): (.+?): (lines|complexity) (\d+)(?:\s+(.*?))?\s*$/.exec(line) ?? [];
          if (inFile !== file) continue;
          if (tail && !/^stays: \S/.test(tail)) context.report({ node: program, messageId: 'reason', data: { name } });
          const key = `${name}: ${metric}`;
          listed.set(
            key,
            [...(listed.get(key) ?? []), Number(value)].sort((a, b) => b - a),
          );
        }
        // The biggest of one name against the biggest listed, and so on: moving a function changes nothing.
        for (const item of found.sort((a, b) => b.value - a.value)) {
          const { node, name, metric, value, limit } = item;
          const allowed = listed.get(`${name}: ${metric}`)?.shift();
          if (allowed === value) continue;
          const messageId = allowed === undefined ? 'over' : value > allowed ? 'grown' : 'shrunk';
          context.report({ loc: head(node), messageId, data: { name, value, limit, listed: allowed, unit: metric } });
        }
        for (const [key, values] of listed) {
          const [name, metric] = [key.slice(0, key.lastIndexOf(': ')), key.slice(key.lastIndexOf(': ') + 2)];
          for (const value of values) {
            context.report({ node: program, messageId: 'gone', data: { name, listed: value, unit: metric } });
          }
        }
      },
    };
  },
};

// One object: ESLint refuses two different plugins under one name.
const mish = {
  rules: {
    'function-limits': functionLimits,
    'guarded-storage': guardedStorage,
    'no-dropped-rejection': noDroppedRejection,
  },
};

export default tseslint.config(
  {
    files: ['{apps,packages}/*/src/**/*.{ts,tsx}'],
    ignores: ['**/*.stories.tsx', 'apps/api/**', 'packages/service-kit/**'],
    plugins: { mish },
    rules: { 'mish/guarded-storage': 'error' },
  },
  // Tests and the e2e suite drop rejections on purpose (an attempt that may fail, a wait that may time out).
  {
    files: ['**/*.{ts,tsx,mts,js,mjs,cjs}'],
    ignores: testFiles,
    plugins: { mish },
    rules: { 'mish/no-dropped-rejection': 'error' },
  },
  // AR-06: size and complexity of functions in production code.
  {
    files: ['{apps,packages,tools}/*/src/**/*.{ts,tsx,mts}'],
    ignores: testFiles,
    plugins: { mish },
    rules: { 'mish/function-limits': 'error' },
  },
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/.turbo/**',
      // Stryker sandbox (R53, local runs only)
      '**/.stryker-tmp/**',
      '**/node_modules/**',
      'docs/**',
      'infra/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      // KD-01: no `any`, no silent catch.
      '@typescript-eslint/no-explicit-any': 'error',
      'no-empty': ['error', { allowEmptyCatch: false }],
      // no-empty accepts a catch block that holds only a comment; that is still a silent catch.
      'no-restricted-syntax': ['error', silentCatch],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-restricted-imports': ['error', { patterns: [bannedStoresPattern] }],
    },
  },
  // Scripts outside the packages: one runs functions inside the page, the other runs in k6.
  {
    files: ['scripts/docs/capture-screenshots.mjs'],
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: ['perf/smoke.js'],
    languageOptions: { globals: { __ENV: 'readonly' } },
  },
  // Test helpers (a local token issuer that signs anything) must never reach production code: static and dynamic
  // imports of @mish/service-kit/testing anywhere, and relative imports of the kit's own testing/ folder.
  {
    files: ['**/*.{ts,tsx}'],
    ignores: testFiles,
    rules: {
      'no-restricted-imports': ['error', { patterns: [bannedStoresPattern, ...testOnlyPatterns] }],
      'no-restricted-syntax': ['error', silentCatch, testingDynamic],
    },
  },
  {
    files: ['packages/service-kit/src/**/*.ts'],
    ignores: testFiles,
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            bannedStoresPattern,
            ...testOnlyPatterns,
            { group: ['**/testing', '**/testing/*'], message: testingMessage },
          ],
        },
      ],
    },
  },

  // MF-01 / #19 in apps (repeats the patterns above: a later no-restricted-imports replaces earlier options).
  {
    files: ['apps/**/*.{ts,tsx}'],
    ignores: testFiles,
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: uiEntryPaths, patterns: [bannedStoresPattern, ...testOnlyPatterns, uiInternalsPattern] },
      ],
    },
  },
  {
    files: appTestFiles,
    rules: {
      'no-restricted-imports': ['error', { paths: uiEntryPaths, patterns: [bannedStoresPattern, uiInternalsPattern] }],
    },
  },
  // S4 in the shell and the remotes (repeats the patterns above, as a later block replaces the options).
  {
    files: [`apps/**/*.${s4Sources}`],
    ignores: [...testFiles, ...apiFiles],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: uiEntryPaths,
          patterns: [bannedStoresPattern, ...testOnlyPatterns, uiInternalsPattern, quizServerPattern, apiZodPattern],
        },
      ],
      'no-restricted-syntax': [
        'error',
        silentCatch,
        testingDynamic,
        apiZodDynamic,
        ...quizServerDynamic,
        ...queryRetry,
        ...writtenQueryKey,
      ],
    },
  },
  {
    files: appTestFiles,
    ignores: apiFiles,
    rules: {
      'no-restricted-imports': [
        'error',
        { paths: uiEntryPaths, patterns: [bannedStoresPattern, uiInternalsPattern, quizServerPattern] },
      ],
      'no-restricted-syntax': ['error', silentCatch, ...quizServerDynamic],
    },
  },
  // S4 in the shared frontend packages too (DEVCR-M3-2 NIT-1): what @mish/ui or @mish/3d-viewer imports ends up in the
  // remote that renders it. quiz-core itself (its entries import each other) and the backend's packages are out.
  {
    files: [`packages/**/*.${s4Sources}`],
    ignores: [...testFiles, 'packages/quiz-core/**', ...backendFiles],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: {
      'no-restricted-imports': ['error', { patterns: [bannedStoresPattern, ...testOnlyPatterns, quizServerPattern] }],
      'no-restricted-syntax': ['error', silentCatch, testingDynamic, ...quizServerDynamic, ...writtenQueryKey],
    },
  },

  // AR-03, MF-02, FE-01: architecture boundaries.
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}'],
    plugins: { boundaries },
    settings: {
      'boundaries/root-path': root,
      'boundaries/include': ['apps/**/*', 'packages/**/*'],
      'boundaries/elements': [
        // A backend module = folder apps/api/src/modules/<module> (R6); its public API is its index.ts.
        { type: 'api-module', pattern: 'apps/api/src/modules/*', capture: ['module'] },
        // #500: the tests of a backend module, apps/api/tests/modules/<module> (mirrors src/). They may reach into their
        // own module, as colocated tests could, and only through index.ts into any other.
        { type: 'api-module-test', pattern: 'apps/api/tests/modules/*', capture: ['module'] },
        { type: 'api', pattern: 'apps/api' },
        { type: 'shell', pattern: 'apps/shell' },
        // Every other app is a Module Federation remote (one per slice).
        { type: 'remote', pattern: 'apps/*', capture: ['remote'] },
        { type: 'package', pattern: 'packages/*', capture: ['package'] },
      ],
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          noWarnOnMultipleProjects: true,
          project: [path.join(root, 'apps/*/tsconfig.json'), path.join(root, 'packages/*/tsconfig.json')],
        },
        node: true,
      },
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'allow',
          policies: [
            {
              disallow: { to: { element: { type: 'api-module', fileInternalPath: '!index.ts' } } },
              message:
                'AR-03: import a backend module only through its public API (apps/api/src/modules/<module>/index.ts).',
            },
            {
              // #500: the last matching policy decides, so this narrows the AR-03 ban above for a module's own tests.
              // Keep it right after that ban: any later policy that disallows imports into api-module overrides it.
              from: { element: { type: 'api-module-test' } },
              allow: {
                to: { element: { type: 'api-module', captured: { module: '{{ from.element.captured.module }}' } } },
              },
            },
            {
              from: { element: { type: 'remote' } },
              disallow: {
                to: { element: { type: 'remote', captured: { remote: '!{{ from.element.captured.remote }}' } } },
              },
              message: 'MF-02: no imports between remotes; talk via the URL or the shell event bus.',
            },
            {
              from: { element: { type: 'remote' } },
              disallow: { to: { element: { type: 'shell' } } },
              message: 'MF-02: a remote must not import from the shell; shared code belongs in packages/.',
            },
            {
              from: { element: { type: 'shell' } },
              disallow: { to: { element: { type: 'remote' } } },
              message:
                'MF-03: the shell loads a remote only through Module Federation (its exposed contract), never by path.',
            },
            {
              from: { element: { types: ['shell', 'remote', 'package'] } },
              disallow: { to: { element: { types: ['api', 'api-module', 'api-module-test'] } } },
              message: 'Frontend code must not import backend code; use the API contract (docs/api).',
            },
            {
              from: { element: { types: ['api', 'api-module', 'api-module-test'] } },
              disallow: { to: { element: { types: ['shell', 'remote'] } } },
              message: 'Backend code must not import frontend apps.',
            },
            {
              from: { element: { type: 'package' } },
              disallow: { to: { element: { types: ['shell', 'remote', 'api', 'api-module', 'api-module-test'] } } },
              message: 'FE-01: packages are lower layers and must not import apps.',
            },
          ],
        },
      ],
    },
  },

  // #534: no call of a deprecated API. The rule needs types, so it covers the files a tsconfig holds: not Storybook's own
  // setup, the two e2e scripts above, scripts/ and perf/ (no tsconfig of their own) or the root vitest*.ts (no tsconfig
  // and no lint task). Deprecated keys of a config object are seen only where the object has a type of its own: the
  // generic defineConfig of Rsbuild gives none, hence `satisfies RsbuildConfig` in the rsbuild configs.
  {
    files: typedFiles,
    ignores: untypedFiles,
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: root } },
    rules: {
      '@typescript-eslint/no-deprecated': [
        'error',
        // lib.dom deprecates one overload of createElement, and the rule then reports `document.createElement` wherever
        // it is named without a call (vi.spyOn, bind).
        { allow: [{ from: 'lib', name: 'createElement' }] },
      ],
    },
  },

  // KD-01: a failed promise is seen. In the browser an unhandled rejection reaches RUM (source `unhandledrejection`),
  // so `void promise` stays the way to say "not awaited" in a React handler or an effect.
  {
    files: typedFiles,
    ignores: untypedFiles,
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
    },
  },
  // In the backend and its job workers an unhandled rejection ends the Node process, and one in a web worker reaches
  // neither the page nor RUM: `void` is not enough there.
  {
    files: ['apps/api/src/**/*.ts', 'packages/service-kit/src/**/*.ts', '{apps,packages}/*/src/**/*.worker.ts'],
    rules: { '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: false }] },
  },

  // Frontend (React): shell, remotes, shared packages.
  {
    files: frontendFiles,
    ignores: backendFiles,
    ...eslintReact.configs['recommended-typescript'],
  },
  {
    files: frontendFiles,
    ignores: backendFiles,
    languageOptions: { globals: { ...globals.browser } },
  },
  {
    files: frontendFiles,
    ignores: backendFiles,
    plugins: { 'react-hooks': reactHooks, i18next },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // VO-04: never inject HTML.
      '@eslint-react/dom-no-dangerously-set-innerhtml': 'error',
      // FE-06: no hard-coded UI text in JSX (text and user-visible attributes); texts come from @mish/i18n (#109).
      // Attributes: only the user-visible ones, so technical props (name="models", to="/x") stay allowed.
      'i18next/no-literal-string': ['error', { mode: 'jsx-only', 'jsx-attributes': { include: [visibleAttributes] } }],
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}', testsFolders],
    rules: { 'i18next/no-literal-string': 'off' },
  },
);
