#!/usr/bin/env node
// @ts-check
// Which heavy checks run outside the per-PR set (variant B, docs/runbooks/ci.md). One place for the path rules, so
// the PR filters in the workflows, the nightly run and the trivy decision of e2e.yml cannot drift apart unnoticed
// (tests/full-ci-plan.test.ts compares PR_PATHS with the `paths:` of each workflow).
//
//   node tools/ci/full-ci-plan.mjs all     < files   # label `full-ci` or a manual run: every heavy check
//   node tools/ci/full-ci-plan.mjs nightly < files   # files changed on main since the last nightly window
//   node tools/ci/full-ci-plan.mjs scan    < files   # files of a PR: "true" when the release images need trivy
//   node tools/ci/full-ci-plan.mjs advise  < files   # files of a PR: "true" when the PR should get `full-ci`
//   node tools/ci/full-ci-plan.mjs require < files   # files of a PR: "true" when it changes the CI itself (RISKY)
//
// all/nightly print a JSON array of { workflow, inputs } for `gh workflow run`; files come one per line on stdin.

import { pathToFileURL } from 'node:url';

/** @typedef {{ workflow: string, inputs?: Record<string, string> }} Run */

/**
 * Glob subset used by GitHub `paths:` filters: `**` crosses directories, `*` does not.
 * @param {string} glob
 * @param {string} file
 */
export function matches(glob, file) {
  let re = '';
  for (let i = 0; i < glob.length; i += 1) {
    if (glob.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 2;
    } else if (glob.startsWith('**', i)) {
      re += '.*';
      i += 1;
    } else if (glob[i] === '*') {
      re += '[^/]*';
    } else {
      re += glob.charAt(i).replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`).test(file);
}

/** @param {string[]} globs @param {string[]} files */
export const any = (globs, files) => files.some((file) => globs.some((glob) => matches(glob, file)));

/** `paths-ignore` of e2e.yml: a PR or a night with only these files has no code to test (tested). */
export const DOCS = ['docs/**', '**/*.md'];
const ROOT_INPUTS = ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'package.json', '.nvmrc'];
const DESIGN_SYSTEM = ['packages/ui/**', 'packages/tokens/**', 'stylelint.config.js'];

/**
 * `paths:` of the pull_request trigger: a PR that clearly touches the package (or the design system it renders).
 * Must equal the workflow files (tested).
 * @type {Record<string, string[]>}
 */
export const PR_PATHS = {
  'storybook.yml': [...DESIGN_SYSTEM, '.github/workflows/storybook.yml'],
  'viewer-storybook.yml': ['packages/3d-viewer/**', ...DESIGN_SYSTEM, '.github/workflows/viewer-storybook.yml'],
  'content-storybook.yml': ['packages/content/**', ...DESIGN_SYSTEM, '.github/workflows/content-storybook.yml'],
  'security-scan.yml': [
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'infra/compose.yaml',
    'infra/security/**',
    '.trivyignore.yaml',
    '.github/workflows/security-scan.yml',
  ],
  'backup-restore.yml': [
    'infra/backup/**',
    'infra/compose.yaml',
    'infra/mongo/**',
    'infra/keycloak/**',
    '.github/workflows/backup-restore.yml',
  ],
};

/**
 * Wider inputs that are not in PR_PATHS (dependencies, shared packages, toolchain): a change there runs the Storybook
 * in the next nightly run instead of on the PR.
 * @type {Record<string, string[]>}
 */
export const NIGHTLY_PATHS = {
  'storybook.yml': [
    ...ROOT_INPUTS,
    'tools/mf-config/**',
    'packages/flags/**',
    // @mish/ui imports dayRangeToUtc and the MF fixture shares @mish/i18n (M2-3).
    'packages/content/**',
    'packages/i18n/**',
  ],
  'viewer-storybook.yml': [
    ...ROOT_INPUTS,
    'packages/i18n/locales/**',
    'packages/i18n/src/**',
    'packages/i18n/package.json',
  ],
  'content-storybook.yml': [...ROOT_INPUTS],
};

/** A PR whose files match runs the trivy job of e2e.yml on the images it just built. */
export const IMAGE_SCAN_PATHS = [
  'infra/**',
  '.dockerignore',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  '.trivyignore.yaml',
  '.github/workflows/e2e.yml',
];

/** Browsers the per-PR run does not cover (chromium runs on every PR). */
const OTHER_BROWSERS = 'firefox webkit';
/** The night tests the merged main in every engine: PRs run on their head, not on the merge with main. */
const ALL_BROWSERS = 'chromium firefox webkit';

/** A PR that changes these runs Storybook only at night; the guard should treat it as RISKY (full-ci). */
export const FULL_CI_ADVISED_PATHS = ['pnpm-lock.yaml', 'packages/i18n/**'];

/**
 * A PR that changes the CI itself: workflows, the guard and its helpers, the scripts the gates call, Renovate. Its own
 * checks cannot vouch for it (it can rewrite them), so the guard must treat it as RISKY: label `full-ci` and a person.
 */
export const FULL_CI_REQUIRED_PATHS = [
  '.github/workflows/**',
  'tools/ci/**',
  'tools/guards/**',
  'renovate.json',
  // Gate scripts, canaries and accept/rule lists the PR workflows run or read to decide pass or fail.
  'scripts/security/**',
  'scripts/api/**',
  '.spectral.yaml',
  '.trivyignore.yaml',
  'commitlint.config.js',
  'e2e/scripts/**',
  'infra/security/trivy-gate.sh',
  'infra/security/sbom.sh',
  'infra/backup/test/backup-restore-test.sh',
];

/**
 * @param {string} mode `all` or `nightly`
 * @param {string[]} files changed files (nightly: on main in the last 25 h)
 * @returns {Run[]}
 */
export function plan(mode, files) {
  if (mode === 'all') {
    return [
      { workflow: 'e2e.yml', inputs: { browsers: OTHER_BROWSERS, scan: 'true' } },
      { workflow: 'storybook.yml' },
      { workflow: 'viewer-storybook.yml' },
      { workflow: 'content-storybook.yml' },
      { workflow: 'security-scan.yml' },
      { workflow: 'backup-restore.yml' },
    ];
  }
  if (mode !== 'nightly') throw new Error(`unknown mode: ${mode}`);
  const code = files.filter((file) => !DOCS.some((glob) => matches(glob, file)));
  /** @type {Run[]} */
  const runs = [];
  // Every engine on the merged main (the PR runs tested heads); trivy ran on the PR when relevant and runs weekly.
  if (code.length > 0) runs.push({ workflow: 'e2e.yml', inputs: { browsers: ALL_BROWSERS, scan: 'false' } });
  for (const [workflow, globs] of Object.entries(NIGHTLY_PATHS)) {
    if (any(globs, files)) runs.push({ workflow });
  }
  return runs;
}

/** @param {string[]} files */
export const needsImageScan = (files) => any(IMAGE_SCAN_PATHS, files);

/** @param {string[]} files */
export const fullCiAdvised = (files) => any(FULL_CI_ADVISED_PATHS, files);

/** @param {string[]} files */
export const fullCiRequired = (files) => any(FULL_CI_REQUIRED_PATHS, files);

/** @param {string[]} files */
export const onlyDocs = (files) => files.every((file) => DOCS.some((glob) => matches(glob, file)));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2] ?? '';
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const files = Buffer.concat(chunks)
    .toString('utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (mode === 'scan') {
    console.log(String(needsImageScan(files)));
  } else if (mode === 'advise') {
    console.log(String(fullCiAdvised(files)));
  } else if (mode === 'require') {
    console.log(String(fullCiRequired(files)));
  } else {
    console.log(JSON.stringify(plan(mode, files)));
  }
}
