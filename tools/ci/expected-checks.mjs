#!/usr/bin/env node
// @ts-check
// The check names a PR must report green before it is merged (docs/runbooks/ci.md, "Podmínka sloučení"), derived
// from its changed files with the same rules the workflows use: `paths:`/`paths-ignore:` and the job names are read
// from .github/workflows, the conditions of the few conditional jobs come from tools/ci/full-ci-plan.mjs. A workflow
// that is disabled in GitHub or fails to start therefore shows up as a missing check instead of passing unnoticed.
//
//   git diff --name-only --no-renames origin/main...HEAD | node tools/ci/expected-checks.mjs [--full-ci]
//   gh api --paginate repos/<owner>/<repo>/pulls/<N>/files | node tools/ci/expected-checks.mjs --files-json [--full-ci]
//
// --no-renames is required: with rename detection (git's default) a file moved out of a protected path is listed
// only under its new name, so fullCiRequired would miss it. `gh pr diff <N> --name-only` also lists only the new name
// of a renamed file; use the API form instead, whose entries carry `previous_filename` (both names are used).
// --files-json reads the JSON of pulls/<N>/files (array(s) of { filename, previous_filename? } or of plain strings).
//
// Prints JSON { checks: string[], fullCiAdvised: boolean, fullCiRequired: boolean }. --full-ci adds `Full CI result`, the one PR check that
// full-ci.yml reports for the runs the label `full-ci` dispatches (those runs do not show up on the PR themselves). fullCiAdvised: the PR changes inputs whose Storybooks run only at night
// (lockfile, i18n), so the guard should treat it as RISKY.
// fullCiRequired: the PR changes the CI itself (.github/workflows, tools/ci, tools/guards, renovate.json, the gate
// scripts): RISKY always, so the guard must require the label `full-ci` (and call this script with --full-ci) and a person's approval.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { any, fullCiAdvised, fullCiRequired, needsImageScan } from './full-ci-plan.mjs';

const WORKFLOWS = path.resolve(import.meta.dirname, '../../.github/workflows');

/** @typedef {{ name?: string, if?: string, strategy?: { matrix?: Record<string, unknown> } }} Job */
/** @typedef {{ paths?: string[], 'paths-ignore'?: string[] } | null} PullRequest */
/** @typedef {{ on: Record<string, unknown>, jobs: Record<string, Job> }} Workflow */

/**
 * Conditional jobs on a PR: `workflow/job` → does the job run (and report a result other than skipped) on this PR?
 * Every job with an `if:` in a PR workflow must be listed here or in ALWAYS_ON_PR (tested).
 * @type {Record<string, (files: string[]) => boolean>}
 */
export const CONDITIONS = {
  'e2e.yml/scan': needsImageScan,
  // firefox and webkit: dispatched runs only (nightly, the label full-ci, by hand), never on a PR.
  'e2e.yml/engines': () => false,
  // Skipped without the label; with it, `result` stands for the dispatched runs (--full-ci).
  'full-ci.yml/plan': () => false,
  'full-ci.yml/dispatch': () => false,
  'full-ci.yml/result': () => false,
};

/**
 * Jobs of a PR workflow that never run on a PR: their `if:` holds only on workflow_dispatch (tested against the
 * workflow). Named one by one, so a new job cannot slip out of the expected checks by a condition.
 */
export const DISPATCHED_ONLY = [
  // The authorization sweep (#365): `needs.images.outputs.authz`, set by the plan only under workflow_dispatch.
  'e2e.yml/authz',
];

/**
 * Jobs with an `if:` that is always true on a PR (`event_name == 'pull_request'`, chromium is always planned: its three
 * shards, the two perf halves and the check `E2E (chromium)` that sums them up, #336; `check` of ci.yml sums up its parts).
 */
export const ALWAYS_ON_PR = [
  'ci.yml/check',
  'ci.yml/dependency-review',
  'e2e.yml/chromium',
  'e2e.yml/perf',
  'e2e.yml/e2e',
];

/** @param {string} file */
export const readWorkflow = (file) => /** @type {Workflow} */ (parse(readFileSync(path.join(WORKFLOWS, file), 'utf8')));

export const workflowFiles = () => readdirSync(WORKFLOWS).filter((file) => file.endsWith('.yml'));

/**
 * The check names of a job: its name with every `${{ matrix.<key> }}` filled in, one name per combination. The engines
 * come from the run (`browsers`); any other matrix key from the job's own literal list (the chromium shards, the perf halves).
 * @param {Job} job
 * @param {string} key
 * @param {string[]} browsers engines of the run (the e2e matrix)
 * @returns {string[]}
 */
export function jobNames(job, key, browsers) {
  /** @type {string[]} */
  let names = [job.name ?? key];
  for (const match of (job.name ?? '').matchAll(/\$\{\{ matrix\.([\w-]+) \}\}/g)) {
    const variable = match[1] ?? '';
    const values = variable === 'browser' ? browsers : job.strategy?.matrix?.[variable];
    if (!Array.isArray(values)) throw new Error(`job ${key}: matrix.${variable} is not a literal list`);
    names = names.flatMap((name) => values.map((value) => name.replace(`\${{ matrix.${variable} }}`, String(value))));
  }
  return names;
}

/**
 * Checks one workflow reports for a pull_request event with these files.
 * @param {string} file
 * @param {string[]} files
 */
export function prChecks(file, files) {
  const workflow = readWorkflow(file);
  if (!('pull_request' in workflow.on)) return [];
  const pr = /** @type {PullRequest} */ (workflow.on.pull_request);
  if (pr?.paths && !any(pr.paths, files)) return [];
  const ignore = pr?.['paths-ignore'];
  if (ignore && files.every((changed) => any(ignore, [changed]))) return [];
  return Object.entries(workflow.jobs).flatMap(([key, job]) => {
    if (DISPATCHED_ONLY.includes(`${file}/${key}`)) return [];
    const condition = CONDITIONS[`${file}/${key}`];
    if (condition && !condition(files)) return [];
    return jobNames(job, key, ['chromium']);
  });
}

/**
 * The check that stands for the runs the label `full-ci` dispatches. Runs started by workflow_dispatch do not appear
 * among a PR's checks, so full-ci.yml waits for them in the job `result` and reports one check on the PR.
 */
export function fullCiChecks() {
  const result = readWorkflow('full-ci.yml').jobs.result;
  if (!result?.name) throw new Error('full-ci.yml has no named job `result`');
  return [result.name];
}

/**
 * Paths from the JSON of the API `pulls/<N>/files` (`gh api --paginate` prints one array per page, concatenated):
 * the new and the previous name of every entry, so a rename out of a protected path is seen.
 * @param {string} text
 * @returns {string[]}
 */
export function filesFromJson(text) {
  const json = text.trim();
  if (!json) throw new Error('--files-json: empty input');
  // `[...][...]` of several pages → one array.
  const pages = /** @type {unknown[]} */ (JSON.parse(`[${json.replace(/\]\s*\[/g, '],[')}]`));
  /** @type {string[]} */
  const files = [];
  for (const entry of pages.flat()) {
    if (typeof entry === 'string') files.push(entry);
    else if (entry && typeof entry === 'object' && 'filename' in entry) {
      const { filename, previous_filename: previous } =
        /** @type {{ filename: string, previous_filename?: string }} */ (entry);
      files.push(filename);
      if (previous) files.push(previous);
    } else throw new Error('--files-json: entries must be strings or { filename } objects');
  }
  return files;
}

/**
 * @param {string[]} files changed files of the PR (base...head)
 * @param {{ fullCi?: boolean }} [options]
 */
export function expectedChecks(files, options = {}) {
  const checks = workflowFiles().flatMap((file) => prChecks(file, files));
  if (options.fullCi) checks.push(...fullCiChecks());
  return {
    checks: [...new Set(checks)],
    fullCiAdvised: fullCiAdvised(files),
    fullCiRequired: fullCiRequired(files),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const input = Buffer.concat(chunks).toString('utf8');
  const files = process.argv.includes('--files-json')
    ? filesFromJson(input)
    : input
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
  console.log(JSON.stringify(expectedChecks(files, { fullCi: process.argv.includes('--full-ci') })));
}
