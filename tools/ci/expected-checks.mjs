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
// Prints JSON { checks: string[], fullCiAdvised: boolean, fullCiRequired: boolean }. --full-ci adds `Full CI result`,
// the check of e2e.yml that sums up what the label `full-ci` adds to the PR's run; not for a docs-only PR, which e2e.yml
// does not run (nothing heavy tests documentation). fullCiAdvised: the PR changes inputs whose Storybooks run only at
// night (lockfile, i18n), so the guard should treat it as RISKY.
// fullCiRequired: the PR changes the CI itself (.github/workflows, tools/ci, tools/guards, renovate.json, the gate
// scripts): RISKY always, so the guard must require the label `full-ci` (and call this script with --full-ci) and a person's approval.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { any, fullCiAdvised, fullCiRequired, needsImageScan, onlyDocs } from './full-ci-plan.mjs';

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
  // The label full-ci only (and the night, by hand); `full-result` stands for them (--full-ci).
  'e2e.yml/engines': () => false,
  'e2e.yml/checks': () => false,
  'e2e.yml/full-result': () => false,
};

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
 * The check names of a job: its name with every `${{ matrix.<key> }}` filled in from the job's own literal list (the
 * chromium shards, the perf halves), one name per combination.
 * @param {Job} job
 * @param {string} key
 * @returns {string[]}
 */
export function jobNames(job, key) {
  /** @type {string[]} */
  let names = [job.name ?? key];
  for (const match of (job.name ?? '').matchAll(/\$\{\{ matrix\.([\w-]+) \}\}/g)) {
    const variable = match[1] ?? '';
    const values = job.strategy?.matrix?.[variable];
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
    const condition = CONDITIONS[`${file}/${key}`];
    if (condition && !condition(files)) return [];
    return jobNames(job, key);
  });
}

/** The check of e2e.yml that sums up what the label `full-ci` adds to the PR's run. */
export function fullCiChecks() {
  const result = readWorkflow('e2e.yml').jobs['full-result'];
  if (!result?.name) throw new Error('e2e.yml has no named job `full-result`');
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
  const docsOnly = files.length > 0 && onlyDocs(files);
  if (options.fullCi && !docsOnly) checks.push(...fullCiChecks());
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
