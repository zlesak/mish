// tools/ci/full-ci-plan.mjs: the path rules of the heavy checks (variant B, docs/runbooks/ci.md) and their agreement
// with the workflow files.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  DOCS,
  IMAGE_SCAN_PATHS,
  NIGHTLY_PATHS,
  PR_PATHS,
  fullCiAdvised,
  fullCiRequired,
  matches,
  needsImageScan,
  plan,
} from '../full-ci-plan.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const script = path.join(root, 'tools/ci/full-ci-plan.mjs');
const workflow = (name: string) =>
  parse(readFileSync(path.join(root, '.github/workflows', name), 'utf8')) as {
    name: string;
    on: Record<
      string,
      {
        paths?: string[];
        'paths-ignore'?: string[];
        types?: string[];
        inputs?: Record<string, unknown>;
        workflows?: string[];
      } | null
    >;
    concurrency?: { group: string };
    permissions?: Record<string, string>;
    jobs: Record<
      string,
      {
        if?: string;
        permissions?: Record<string, string>;
        steps: { run?: string; uses?: string; with?: Record<string, unknown> }[];
      }
    >;
  };
const workflowsOf = (runs: { workflow: string }[]) => runs.map((run) => run.workflow);
const cli = (mode: string, files: string[]) =>
  execFileSync('node', [script, mode], { input: files.join('\n'), encoding: 'utf8' }).trim();

describe('matches (GitHub paths glob)', () => {
  it.each([
    ['docs/**', 'docs/runbooks/ci.md', true],
    ['**/*.md', 'README.md', true],
    ['**/*.md', 'apps/shell/README.md', true],
    ['packages/ui/**', 'packages/ui/src/button.tsx', true],
    ['packages/ui/**', 'packages/ui-kit/x.ts', false],
    ['package.json', 'apps/shell/package.json', false],
    ['.nvmrc', 'x.nvmrc', false],
  ])('%s vs %s → %s', (glob, file, expected) => {
    expect(matches(glob, file)).toBe(expected);
  });
});

describe('PR path filters', () => {
  it.each(Object.keys(PR_PATHS))('%s: the pull_request paths equal PR_PATHS', (name) => {
    expect(workflow(name).on.pull_request?.paths).toEqual(PR_PATHS[name]);
  });

  it.each(Object.keys(NIGHTLY_PATHS))('%s: nightly inputs do not repeat what the PR already ran', (name) => {
    const pr = PR_PATHS[name] ?? [];
    expect(pr.length).toBeGreaterThan(0);
    for (const glob of NIGHTLY_PATHS[name] ?? []) expect(pr).not.toContain(glob);
  });

  it.each([...Object.keys(PR_PATHS), 'e2e.yml'])('%s can be dispatched (nightly, label full-ci, by hand)', (name) => {
    expect(workflow(name).on).toHaveProperty('workflow_dispatch');
  });
});

describe('plan', () => {
  it('all (label full-ci) dispatches every heavy check, e2e with the engines the PR did not run and trivy', () => {
    const runs = plan('all', []);
    expect(workflowsOf(runs)).toEqual([
      'e2e.yml',
      'storybook.yml',
      'viewer-storybook.yml',
      'content-storybook.yml',
      'security-scan.yml',
      'backup-restore.yml',
    ]);
    expect(runs[0]).toEqual({ workflow: 'e2e.yml', inputs: { browsers: 'firefox webkit', scan: 'true' } });
  });

  it('nightly does nothing when main did not change, or changed only in docs', () => {
    expect(plan('nightly', [])).toEqual([]);
    expect(plan('nightly', ['docs/runbooks/ci.md', 'README.md'])).toEqual([]);
  });

  it('nightly runs every engine, chromium included, on the merged main after a code change, without trivy', () => {
    expect(plan('nightly', ['apps/api/src/main.ts'])).toEqual([
      { workflow: 'e2e.yml', inputs: { browsers: 'chromium firefox webkit', scan: 'false' } },
    ]);
  });

  it('nightly runs every Storybook after a dependency change (lockfile is not a PR filter any more)', () => {
    expect(workflowsOf(plan('nightly', ['pnpm-lock.yaml']))).toEqual([
      'e2e.yml',
      'storybook.yml',
      'viewer-storybook.yml',
      'content-storybook.yml',
    ]);
  });

  it('nightly runs the @mish/ui Storybook after an i18n change, not after a ui change (the PR ran it)', () => {
    expect(workflowsOf(plan('nightly', ['packages/i18n/locales/cs/common.json']))).toEqual([
      'e2e.yml',
      'storybook.yml',
      'viewer-storybook.yml',
    ]);
    expect(workflowsOf(plan('nightly', ['packages/ui/src/button.tsx']))).toEqual(['e2e.yml']);
  });

  it('rejects an unknown mode', () => {
    expect(() => plan('weekly', [])).toThrow(/unknown mode/);
  });
});

describe('image scan on a PR', () => {
  it.each(['infra/docker/web.Dockerfile', 'infra/nginx/nginx.conf', 'pnpm-lock.yaml', '.dockerignore'])(
    'scans the release images when %s changes',
    (file) => {
      expect(needsImageScan([file])).toBe(true);
    },
  );

  it.each(['apps/api/src/main.ts', 'packages/ui/src/button.tsx', 'apps/shell/package.json'])(
    'does not scan when only %s changes',
    (file) => {
      expect(needsImageScan([file])).toBe(false);
    },
  );

  it('the list includes the e2e workflow itself, so a change of the scan job runs it', () => {
    expect(IMAGE_SCAN_PATHS).toContain('.github/workflows/e2e.yml');
  });
});

describe('CLI', () => {
  it('prints the plan as JSON for the dispatcher', () => {
    expect(JSON.parse(cli('nightly', ['packages/content/src/x.ts']))).toEqual([
      { workflow: 'e2e.yml', inputs: { browsers: 'chromium firefox webkit', scan: 'false' } },
      { workflow: 'storybook.yml' },
    ]);
  });

  it('prints true/false for the scan decision', () => {
    expect(cli('scan', ['infra/compose.yaml'])).toBe('true');
    expect(cli('scan', ['apps/api/src/x.ts'])).toBe('false');
  });

  it('advises full-ci for a lockfile or i18n change (their Storybooks run only at night)', () => {
    expect(cli('advise', ['pnpm-lock.yaml'])).toBe('true');
    expect(fullCiAdvised(['packages/i18n/locales/cs/quizzes.json'])).toBe(true);
    expect(fullCiAdvised(['packages/ui/src/button.tsx'])).toBe(false);
  });

  it('requires full-ci for a change of the CI itself (workflows, tools/ci, guards, renovate, gate scripts)', () => {
    for (const file of [
      '.github/workflows/ci.yml',
      'tools/ci/expected-checks.mjs',
      'tools/ci/src/x.test.ts',
      'tools/guards/gitleaks-canary.sh',
      'renovate.json',
      'scripts/security/check-matrix.sh',
      'scripts/security/check-matrix-canary.sh',
      'scripts/api/spectral-canary.sh',
      'scripts/api/spectral-functions/x.js',
      '.spectral.yaml',
      '.trivyignore.yaml',
      'commitlint.config.js',
      'e2e/scripts/stack.sh',
      'infra/security/trivy-gate.sh',
      'infra/security/sbom.sh',
      'infra/backup/test/backup-restore-test.sh',
    ]) {
      expect(fullCiRequired(['docs/x.md', file]), file).toBe(true);
      expect(cli('require', [file]), file).toBe('true');
    }
    for (const file of [
      'apps/api/src/x.ts',
      'docs/runbooks/ci.md',
      'pnpm-lock.yaml',
      '.github/pull_request_template.md',
    ])
      expect(fullCiRequired([file]), file).toBe(false);
    expect(cli('require', ['apps/api/src/x.ts'])).toBe('false');
  });
});

describe('workflows (variant B)', () => {
  it('e2e.yml runs only chromium on a PR and takes the browsers and the scan from the dispatch inputs', () => {
    const e2e = workflow('e2e.yml');
    expect(Object.keys(e2e.on.workflow_dispatch?.inputs ?? {})).toEqual(['full_ci_id', 'browsers', 'scan', 'workers']);
    // #336: the trial of 3 workers per chromium shard is by hand only; every other run (PR, full-ci, night) uses 2.
    expect(e2e.on.workflow_dispatch?.inputs?.['workers']).toMatchObject({ type: 'choice', default: '2' });
    const planStep = e2e.jobs.images!.steps.find((step) => /full-ci-plan\.mjs scan/.test(step.run ?? ''));
    expect(planStep?.run).toMatch(/browsers='\["chromium"\]'/);
  });

  it('no workflow repeats e2e, Storybook or trivy on a push to main', () => {
    for (const name of ['e2e.yml', ...Object.keys(PR_PATHS), 'mf-checks.yml']) {
      expect(workflow(name).on, name).not.toHaveProperty('push');
    }
  });

  it('e2e.yml paths-ignore is DOCS (the nightly "code changed" rule and the guard rely on it)', () => {
    expect(workflow('e2e.yml').on.pull_request?.['paths-ignore']).toEqual(DOCS);
  });

  it('full-ci.yml plans only for the full-ci label on a branch of this repository', () => {
    const full = workflow('full-ci.yml');
    expect(full.on.pull_request?.types).toEqual(['labeled', 'synchronize', 'reopened']);
    const job = full.jobs.plan!;
    expect(job.if).toMatch(/contains\(github\.event\.pull_request\.labels\.\*\.name, 'full-ci'\)/);
    expect(job.if).toMatch(/github\.event\.label\.name == 'full-ci'/);
    expect(job.if).toMatch(/github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
  });

  it('full-ci.yml: a run that will not dispatch gets its own concurrency group, so it cannot cancel a dispatch', () => {
    const group = workflow('full-ci.yml').concurrency!.group;
    expect(group).toMatch(/contains\(github\.event\.pull_request\.labels\.\*\.name, 'full-ci'\)/);
    expect(group).toMatch(/github\.event\.label\.name == 'full-ci'/);
    expect(group).toMatch(/\|\| github\.run_id \}\}$/);
  });

  it('full-ci.yml: the job that runs repository code is read-only and keeps no token; only dispatch may write', () => {
    const full = workflow('full-ci.yml');
    expect(full.permissions).toEqual({});
    const { plan: planJob, dispatch } = full.jobs;
    expect(planJob!.permissions).toEqual({ contents: 'read' });
    const checkouts = planJob!.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkouts.length).toBe(1);
    expect(checkouts[0]!.with?.['persist-credentials']).toBe(false);
    expect(dispatch!.permissions).toEqual({ actions: 'write' });
    expect(dispatch!.steps.some((step) => step.uses?.startsWith('actions/checkout@'))).toBe(false);
  });

  it('full-ci.yml: `Full CI result` waits for every dispatched run on the PR head, read-only, never for forks', () => {
    const full = workflow('full-ci.yml');
    const result = full.jobs.result! as (typeof full.jobs)[string] & {
      name: string;
      needs: string[];
      env: Record<string, string>;
      'timeout-minutes': number;
    };
    expect(result.name).toBe('Full CI result');
    expect(result.permissions).toEqual({ actions: 'read' });
    expect(result.steps.some((step) => step.uses?.startsWith('actions/checkout@'))).toBe(false);
    // Runs only after the plan job, which carries the label and fork conditions; red (not skipped) when the dispatch failed.
    expect(result.needs).toEqual(['plan', 'dispatch']);
    expect(result.if).toMatch(/!cancelled\(\) && needs\.plan\.result == 'success'/);
    expect(result.env.FULL_CI_ID).toBe('${{ needs.dispatch.outputs.id }}');
    const run = result.steps.map((step) => step.run ?? '').join('\n');
    // Behaviour (run ids, deadline, states, fail-closed) is tested by running the steps: full-ci-wait.test.ts.
    expect(run).toMatch(/gh api "repos\/\$GH_REPO\/actions\/runs\/\$id"/);
    expect(run).not.toMatch(/gh run list/);
    expect(run).toMatch(/\[ "\$state" = success \] \|\| failed\+=/);
    expect(run).toMatch(/\|\| \{ echo "::error::unreadable plan: \$PLAN"; exit 1; \}/);
    expect(run).toMatch(/\[ "\$DISPATCH" != success \]/);
    expect(result['timeout-minutes']).toBeGreaterThanOrEqual(30);
  });

  it('ci-alert.yml watches every workflow that runs on main without a PR (dispatched, weekly) and Full CI itself', () => {
    const watched = workflow('ci-alert.yml').on.workflow_run?.workflows ?? [];
    const names = [...new Set(plan('all', []).map((run) => workflow(run.workflow).name))];
    expect([...watched].sort()).toEqual([...names, workflow('full-ci.yml').name].sort());
  });

  it('public repository: no pull_request_target and no secrets in any workflow', () => {
    for (const name of readdirSync(path.join(root, '.github/workflows'))) {
      const text = readFileSync(path.join(root, '.github/workflows', name), 'utf8');
      expect(text, name).not.toMatch(/pull_request_target/);
      expect(text, name).not.toMatch(/secrets\./);
    }
  });

  it('the release images are built once per e2e run: no other PR workflow builds them', () => {
    for (const name of ['security-scan.yml', 'mf-checks.yml', 'ci.yml']) {
      const steps = Object.values(workflow(name).jobs).flatMap((job) => job.steps);
      expect(
        steps.some((step) => step.uses?.startsWith('docker/build-push-action')),
        name,
      ).toBe(false);
    }
  });
});
