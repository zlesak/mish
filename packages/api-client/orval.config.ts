// @mish/api-client generated from the contracts in docs/api (ADR 0004 R18, DS-03): one target per contract file, so a
// remote imports only its own module's functions and hooks. Regenerate with `pnpm --filter @mish/api-client generate`;
// `check:generated` (run by lint) fails when src/generated differs from what this config writes.
import { defineConfig, type Options } from 'orval';

/** Contract file → entry point of the package (`@mish/api-client/<name>`); module names as in docs/api/README.md. */
export const contracts = {
  models: 'model.yaml',
  chapters: 'chapter.yaml',
  quizzes: 'quiz.yaml',
  assessment: 'assessment.yaml',
  search: 'search.yaml',
  courses: 'course.yaml',
  operations: 'operations.yaml',
  users: 'users.yaml',
  docs: 'docs.yaml',
  analytics: 'analytics.yaml',
  summary: 'summary.yaml',
} as const;

const outDir = process.env['MISH_API_CLIENT_OUT'] ?? 'src/generated';

// Contracts reference the shared components in common.yaml (Problem, Page, parameters) and each other's schemas
// (assessment → quiz, course → chapter); only files of docs/api may be followed.
const allow = ['./common.yaml', ...Object.values(contracts).map((file) => `./${file}`)];

function input(file: string): Options['input'] {
  return { target: `../../docs/api/${file}`, parserOptions: { externalRefs: { allow } } };
}

const targets: Record<string, Options> = {};
for (const [name, file] of Object.entries(contracts)) {
  // Functions and TanStack Query hooks; every request goes through apiFetch (Authorization, X-Request-Id, Problem).
  targets[name] = {
    input: input(file),
    output: {
      mode: 'single',
      target: `${outDir}/${name}.ts`,
      client: 'react-query',
      httpClient: 'fetch',
      baseUrl: '/api',
      formatter: 'prettier',
      override: {
        mutator: { path: './src/fetcher.ts', name: 'apiFetch' },
        fetch: { includeHttpResponseReturnType: false },
      },
    },
  };
  // zod schemas for forms and response checks (DS-03).
  targets[`${name}Zod`] = {
    input: input(file),
    output: { mode: 'single', target: `${outDir}/${name}.zod.ts`, client: 'zod', formatter: 'prettier' },
  };
}

export default defineConfig(targets);
