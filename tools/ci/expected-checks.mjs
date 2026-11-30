#!/usr/bin/env node
// @ts-check
// The check names a PR must report green before it is merged (docs/runbooks/ci.md, "Podmínka sloučení"), derived
// from its changed files with the same rules the workflows use: `paths:`/`paths-ignore:` and the job names are read
// from .github/workflows, the conditions of the few conditional jobs come from tools/ci/full-ci-plan.mjs. A workflow
// that is disabled in GitHub or fails to start therefore shows up as a missing check instead of passing unnoticed.
//
//   git diff --name-only origin/main...HEAD | node tools/ci/expected-checks.mjs [--full-ci]
//
// Prints JSON { checks: string[], fullCiAdvised: boolean }. --full-ci adds the checks of the runs that the label
// `full-ci` dispatches (full-ci.yml). fullCiAdvised: the PR changes inputs whose Storybooks run only at night
// (lockfile, i18n), so the guard should treat it as RISKY.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse } from 'yaml';
import { any, fullCiAdvised, needsImageScan, plan } from './full-ci-plan.mjs';

const WORKFLOWS = path.resolve(import.meta.dirname, '../../.github/workflows');

/** @typedef {{ name?: string, if?: string }} Job */
/** @typedef {{ paths?: string[], 'paths-ignore'?: string[] } | null} PullRequest */
/** @typedef {{ on: Record<string, unknown>, jobs: Record<string, Job> }} Workflow */

/**
 * Conditional jobs on a PR: `workflow/job` → does the job run (and report a result other than skipped) on this PR?
 * Every job with an `if:` in a PR workflow must be listed here or in ALWAYS_ON_PR (tested).
 * @type {Record<string, (files: string[]) => boolean>}
 */
export const CONDITIONS = {
  'e2e.yml/scan': needsImageScan,
  // The dispatcher is skipped without the label; with it, what counts are the runs it dispatches (--full-ci).
  'full-ci.yml/plan': () => false,
  'full-ci.yml/dispatch': () => false,
};

/** Jobs with an `if:` that is always true on a PR (`event_name == 'pull_request'`, chromium is always planned). */
export const ALWAYS_ON_PR = ['ci.yml/dependency-review', 'e2e.yml/e2e'];

/** @param {string} file */
export const readWorkflow = (file) => /** @type {Workflow} */ (parse(readFileSync(path.join(WORKFLOWS, file), 'utf8')));

export const workflowFiles = () => readdirSync(WORKFLOWS).filter((file) => file.endsWith('.yml'));

/**
 * @param {Job} job
 * @param {string} key
 * @param {string[]} browsers engines of the run (the e2e matrix)
 */
function jobNames(job, key, browsers) {
  const name = job.name ?? key;
  return name.includes('${{ matrix.browser }}')
    ? browsers.map((browser) => name.replace('${{ matrix.browser }}', browser))
    : [name];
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
    return jobNames(job, key, ['chromium']);
  });
}

/** Checks of the runs the label `full-ci` dispatches on the PR branch. */
export function fullCiChecks() {
  return plan('all', []).flatMap(({ workflow: file, inputs }) => {
    const workflow = readWorkflow(file);
    const browsers = (inputs?.browsers ?? '').split(' ').filter(Boolean);
    return Object.entries(workflow.jobs).flatMap(([key, job]) => {
      if (file === 'e2e.yml' && key === 'scan' && inputs?.scan !== 'true') return [];
      return jobNames(job, key, browsers);
    });
  });
}

/**
 * @param {string[]} files changed files of the PR (base...head)
 * @param {{ fullCi?: boolean }} [options]
 */
export function expectedChecks(files, options = {}) {
  const checks = workflowFiles().flatMap((file) => prChecks(file, files));
  if (options.fullCi) checks.push(...fullCiChecks());
  return { checks: [...new Set(checks)], fullCiAdvised: fullCiAdvised(files) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const files = Buffer.concat(chunks)
    .toString('utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  console.log(JSON.stringify(expectedChecks(files, { fullCi: process.argv.includes('--full-ci') })));
}
