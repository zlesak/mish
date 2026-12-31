// What GitHub would run of the workflow files for an event: which jobs run and which show as skipped, by their check
// names. It evaluates the `paths:` filters, the `if:` expressions and literal or computed matrices, follows `uses:` of
// local reusable workflows, and runs the `plan` steps of the files as they stand (with a fake `git` that lists the
// changed files). Only what these workflows use of the expression language is supported.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { any } from '../full-ci-plan.mjs';

export type Result = 'success' | 'failure' | 'cancelled' | 'skipped';
type Values = Record<string, unknown>;
interface Step {
  id?: string;
  if?: string;
  run?: string;
  env?: Values;
}
interface Job {
  name?: string;
  if?: string;
  needs?: string | string[];
  uses?: string;
  with?: Values;
  env?: Values;
  outputs?: Record<string, string>;
  strategy?: { matrix: Record<string, unknown> };
  steps?: Step[];
}
interface Workflow {
  env?: Values;
  on: Record<string, Values | null>;
  jobs: Record<string, Job>;
}

export interface Scenario {
  event: 'pull_request' | 'schedule' | 'workflow_dispatch';
  /** Changed files: of the PR, or on main since the last night. */
  files?: string[];
  /** The labels the API returns when the run asks. */
  labels?: string[];
  /** The API call for the labels fails. */
  apiError?: boolean;
  fork?: boolean;
  /** Results to report for jobs that run, by check name (default `success`). */
  results?: Record<string, Result>;
}

export interface Check {
  name: string;
  result: Result;
  job: Job;
  matrix?: Values;
  inputs: Values;
}

const truthy = (value: unknown) => value !== undefined && value !== null && value !== false && value !== '';

/** One expression, without the `${{ }}`. */
function evaluate(source: string, context: Values): unknown {
  const code = source
    .split(/('[^']*')/)
    .map((part, i) => (i % 2 ? part : part.replace(/(?<=[\w)])\.(?=[a-zA-Z_])/g, '?.').replace(/([!=])=/g, '$1==')))
    .join('');
  const functions: Values = {
    contains: (list: unknown, item: string) =>
      Array.isArray(list) ? list.includes(item) : String(list ?? '').includes(item),
    format: (text: string, ...args: unknown[]) => text.replace(/\{(\d)\}/g, (_, i) => String(args[Number(i)])),
    fromJSON: (text: string) => JSON.parse(text) as unknown,
    toJSON: (value: unknown) => JSON.stringify(value),
    cancelled: () => false,
    always: () => true,
  };
  const scope = {
    github: {},
    inputs: {},
    needs: {},
    matrix: {},
    env: {},
    steps: {},
    jobs: {},
    ...functions,
    ...context,
  };
  return new Function(...Object.keys(scope), `return (${code});`)(...Object.values(scope)) as unknown;
}

function fill(value: unknown, context: Values): unknown {
  if (typeof value !== 'string') return value;
  const whole = /^\$\{\{((?:(?!\}\}).)*)\}\}$/s.exec(value);
  if (whole) return evaluate(whole[1]!, context);
  return value.replace(/\$\{\{(.*?)\}\}/gs, (_, source: string) => String(evaluate(source, context) ?? ''));
}
const fillAll = (values: Values | undefined, context: Values) =>
  Object.fromEntries(Object.entries(values ?? {}).map(([key, value]) => [key, fill(value, context)]));
const asText = (value: unknown) => (typeof value === 'object' && value ? JSON.stringify(value) : String(value ?? ''));

/**
 * Runs the steps `label` and `plan` of a job as they stand and returns their outputs, with `failed` when one of them
 * did. After a failure (also the job's own, `failed`) only steps with a status function in their `if:` run.
 */
function runSteps(root: string, job: Job, env: Values, context: Values, scenario: Scenario, failed: boolean) {
  const steps: Record<string, { outputs: Record<string, string> }> = {};
  for (const step of job.steps ?? []) {
    if (!step.run || !['base', 'label', 'plan'].includes(step.id ?? '')) continue;
    const condition = String(step.if ?? 'true').replace(/^\$\{\{([\s\S]*)\}\}\s*$/, '$1');
    const status = /(cancelled|always|failure)\(\)/.test(condition);
    const scope = { ...context, steps };
    if ((failed && !status) || !truthy(evaluate(condition, scope))) continue;
    const dir = mkdtempSync(path.join(tmpdir(), 'sim-'));
    try {
      writeFileSync(path.join(dir, 'changed'), (scenario.files ?? []).map((file) => `${file}\n`).join(''));
      writeFileSync(path.join(dir, 'labels'), (scenario.labels ?? []).map((label) => `${label}\n`).join(''));
      const out = path.join(dir, 'output');
      writeFileSync(out, '');
      const variables = { ...env, ...fillAll(job.env, scope), ...fillAll(step.env, scope) };
      const run = spawnSync('bash', ['-c', step.run], {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: process.env['PATH'],
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: out,
          GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
          'BASH_FUNC_git%%': `() { [ "$1" = cat-file ] || cat '${dir}/changed'; }`,
          'BASH_FUNC_gh%%': `() { ${scenario.apiError ? 'echo "HTTP 500" >&2; return 1' : `cat '${dir}/labels'`}; }`, // `gh api` for labels, `gh run list` for the last green night
          ...Object.fromEntries(Object.entries(variables).map(([key, value]) => [key, asText(value)])),
        },
      });
      if (run.status !== 0) {
        if (step.id === 'label') {
          failed = true;
          continue;
        }
        throw new Error(`plan step failed: ${run.stderr}`);
      }
      steps[step.id!] = {
        outputs: Object.fromEntries(
          readFileSync(out, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
        ),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return { steps, failed };
}

export const readWorkflow = (root: string, file: string) =>
  parse(readFileSync(path.join(root, '.github/workflows', file), 'utf8')) as Workflow;

export function triggered(workflow: Workflow, scenario: Scenario) {
  if (!(scenario.event in workflow.on)) return false;
  if (scenario.event !== 'pull_request') return true;
  const filter = workflow.on['pull_request'] as { paths?: string[]; 'paths-ignore'?: string[] } | null;
  const files = scenario.files ?? [];
  if (filter?.paths && !any(filter.paths, files)) return false;
  const ignore = filter?.['paths-ignore'];
  return !(ignore && files.every((file) => any(ignore, [file])));
}

const githubContext = (scenario: Scenario): Values => ({
  event_name: scenario.event,
  repository: 'o/r',
  ref: 'refs/heads/x',
  head_ref: 'x',
  ref_name: 'x',
  sha: 'abc',
  event:
    scenario.event === 'pull_request'
      ? {
          pull_request: {
            number: 1,
            head: { sha: 'abc', repo: { full_name: scenario.fork ? 'f/r' : 'o/r' } },
            base: { sha: 'base' },
          },
        }
      : {},
});

/**
 * @param root repository root holding the workflow files
 * @param inputs inputs of a dispatched or called run
 */
export function simulate(
  root: string,
  file: string,
  scenario: Scenario,
  inputs: Values = {},
  prefix = '',
): { checks: Check[]; jobs: Record<string, { result: Result; outputs: Values }> } {
  const workflow = readWorkflow(root, file);
  const github = githubContext(scenario);
  const declared = (workflow.on[scenario.event]?.['inputs'] ?? {}) as Record<string, { default?: unknown }>;
  const given: Values =
    scenario.event === 'workflow_dispatch' && !prefix
      ? { ...Object.fromEntries(Object.entries(declared).map(([k, v]) => [k, v.default])), ...inputs }
      : inputs;
  const env = fillAll(workflow.env, { github, inputs: given });
  const checks: Check[] = [];
  const jobs: Record<string, { result: Result; outputs: Values }> = {};
  const pending = Object.entries(workflow.jobs);
  while (pending.length) {
    const at = pending.findIndex(([, job]) => [job.needs ?? []].flat().every((need) => need in jobs));
    if (at < 0) throw new Error(`${file}: needs that never finish`);
    const [key, job] = pending.splice(at, 1)[0]!;
    const needs = Object.fromEntries([job.needs ?? []].flat().map((need) => [need, jobs[need]!]));
    const context: Values = { github, inputs: given, needs, env };
    const condition = String(job.if ?? 'true').replace(/^\$\{\{([\s\S]*)\}\}\s*$/, '$1');
    const status = /(cancelled|always|failure)\(\)/.test(condition);
    const runs =
      (status || Object.values(needs).every((need) => need.result === 'success')) &&
      truthy(evaluate(condition, context));
    const name = prefix + (job.name ?? key);
    if (!runs) {
      checks.push({ name, result: 'skipped', job, inputs: given });
      jobs[key] = { result: 'skipped', outputs: {} };
      continue;
    }
    if (job.uses) {
      const called = job.uses.replace('./.github/workflows/', '');
      const callee = readWorkflow(root, called);
      const declaredInputs = (callee.on['workflow_call']?.['inputs'] ?? {}) as Record<string, { default?: unknown }>;
      const withValues = fillAll(job.with, context);
      for (const input of Object.keys(withValues)) {
        if (!(input in declaredInputs)) throw new Error(`${called} has no input ${input}`);
      }
      const passed = {
        ...Object.fromEntries(Object.entries(declaredInputs).map(([k, v]) => [k, v.default])),
        ...withValues,
      };
      const inner = simulate(root, called, scenario, passed, `${name} / `);
      checks.push(...inner.checks);
      const results = Object.values(inner.jobs).map((j) => j.result);
      const result = results.includes('failure')
        ? 'failure'
        : results.includes('cancelled')
          ? 'cancelled'
          : results.every((r) => r === 'skipped')
            ? 'skipped'
            : 'success';
      const outputs = (callee.on['workflow_call']?.['outputs'] ?? {}) as Record<string, { value: string }>;
      jobs[key] = {
        result,
        outputs: Object.fromEntries(Object.entries(outputs).map(([k, v]) => [k, fill(v.value, { jobs: inner.jobs })])),
      };
      continue;
    }
    let combinations: (Values | undefined)[] = [undefined];
    const matrix = job.strategy?.matrix;
    if (matrix) {
      combinations =
        'include' in matrix
          ? (fill(matrix['include'], context) as Values[])
          : Object.entries(matrix).reduce<Values[]>(
              (all, [k, values]) =>
                all.flatMap((c) => (fill(values, context) as unknown[]).map((value) => ({ ...c, [k]: value }))),
              [{}],
            );
      if (!combinations.length) throw new Error(`${name}: empty matrix`);
    }
    const results: Result[] = combinations.map((values) => {
      const check = String(fill(job.name ?? key, { ...context, matrix: values }));
      const result = scenario.results?.[prefix + check] ?? 'success';
      checks.push({ name: prefix + check, result, job, matrix: values, inputs: given });
      return result;
    });
    let result: Result = results.find((r) => r === 'failure') ?? results.find((r) => r !== 'success') ?? 'success';
    // A cancelled job runs no further step; a failed one runs those that ask to.
    const ran =
      result === 'cancelled'
        ? { steps: {}, failed: true }
        : runSteps(root, job, env, context, scenario, result !== 'success');
    if (ran.failed && result === 'success') {
      result = 'failure';
      checks.at(-1)!.result = result;
    }
    const steps = { ...ran.steps, version: { outputs: { version: 'v' } } };
    jobs[key] = { result, outputs: fillAll(job.outputs, { ...context, steps }) };
  }
  return { checks, jobs };
}

/** Workflows whose jobs the label `full-ci`, the night and a manual run are about. */
export const HEAVY = [
  'e2e.yml',
  'full-ci.yml',
  'storybook.yml',
  'viewer-storybook.yml',
  'content-storybook.yml',
  'security-scan.yml',
  'backup-restore.yml',
];

/** Every check of the heavy workflows the event itself starts (not the weekly schedules of single workflows). */
export const runAll = (root: string, scenario: Scenario) =>
  HEAVY.filter((file) => scenario.event === 'pull_request' || file === 'full-ci.yml')
    .filter((file) => triggered(readWorkflow(root, file), scenario))
    .flatMap((file) => simulate(root, file, scenario).checks);
