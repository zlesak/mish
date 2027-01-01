// tools/ci/full-ci-plan.mjs: the path rules of the heavy checks (variant B, docs/runbooks/ci.md) and their agreement
// with the workflow files.
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';
import {
  CHECKS,
  CODE_PATHS,
  IMAGE_SCAN_PATHS,
  NIGHTLY_PATHS,
  PR_PATHS,
  engineMatrix,
  fullCiAdvised,
  fullCiRequired,
  labelledChecks,
  any,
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
        uses?: string;
        permissions?: Record<string, string>;
        steps: { run?: string; uses?: string; with?: Record<string, unknown> }[];
      }
    >;
  };
const checksOf = (mode: string, files: string[]) =>
  Object.entries(plan(mode, files).checks)
    .filter(([, wanted]) => wanted)
    .map(([name]) => name);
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

  it.each([...Object.keys(PR_PATHS), 'e2e.yml'])(
    '%s can be called and dispatched (nightly, label, by hand)',
    (name) => {
      expect(workflow(name).on).toHaveProperty('workflow_dispatch');
      expect(workflow(name).on).toHaveProperty('workflow_call');
      // A called run shares no group with the caller's other runs or with a run the PR paths started.
      expect(workflow(name).concurrency?.group).toMatch(
        /\$\{\{ inputs\.called && github\.run_id \|\| github\.ref \}\}$/,
      );
    },
  );
});

describe('plan', () => {
  it('all (a manual run) is every heavy check, e2e with the engines a PR does not run and trivy', () => {
    expect(plan('all', []).e2e).toEqual({ browsers: 'firefox webkit', scan: true });
    expect(checksOf('all', [])).toEqual(Object.keys(CHECKS));
  });

  it('nightly does nothing when main did not change, or changed only in docs', () => {
    for (const files of [[], ['docs/runbooks/ci.md', 'README.md']]) {
      expect(plan('nightly', files).e2e).toBeNull();
      expect(checksOf('nightly', files)).toEqual([]);
    }
  });

  it('nightly runs every engine, chromium included, on the merged main after a code change, without trivy', () => {
    expect(plan('nightly', ['apps/api/src/main.ts']).e2e).toEqual({
      browsers: 'chromium firefox webkit',
      scan: false,
    });
    expect(checksOf('nightly', ['apps/api/src/main.ts'])).toEqual([]);
  });

  it('nightly runs every Storybook after a dependency change (lockfile is not a PR filter any more)', () => {
    expect(checksOf('nightly', ['pnpm-lock.yaml'])).toEqual(['storybook', 'viewer', 'content']);
  });

  it('nightly runs the @mish/ui Storybook after an i18n change, not after a ui change (the PR ran it)', () => {
    expect(checksOf('nightly', ['packages/i18n/locales/cs/common.json'])).toEqual(['storybook', 'viewer']);
    expect(checksOf('nightly', ['packages/ui/src/button.tsx'])).toEqual([]);
  });

  it('the label adds the checks whose PR paths did not start them', () => {
    expect(Object.values(labelledChecks(['apps/api/x.ts']))).not.toContain(false);
    expect(labelledChecks(['packages/ui/x.ts', 'infra/compose.yaml'])).toEqual({
      storybook: false,
      viewer: false,
      content: false,
      security: false,
      backup: false,
    });
  });

  it('WebKit runs in three shards, Firefox in two', () => {
    expect(engineMatrix(['firefox', 'webkit']).map((m) => `${m.browser} ${m.shard}/${m.of}`)).toEqual([
      'firefox 1/2',
      'firefox 2/2',
      'webkit 1/3',
      'webkit 2/3',
      'webkit 3/3',
    ]);
    expect(() => engineMatrix(['opera'])).toThrow(/no shards/);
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
  it('prints the plan, the labelled checks and the engine shards as JSON', () => {
    expect(JSON.parse(cli('nightly', ['packages/content/src/x.ts']))).toEqual(
      plan('nightly', ['packages/content/x.ts']),
    );
    expect(JSON.parse(cli('labelled', ['apps/api/x.ts']))).toEqual(labelledChecks(['apps/api/x.ts']));
    expect(JSON.parse(cli('engines', ['firefox webkit']))).toEqual(engineMatrix(['firefox', 'webkit']));
    expect(JSON.parse(cli('engines', ['']))).toEqual([]);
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
    expect(Object.keys(e2e.on.workflow_dispatch?.inputs ?? {})).toEqual(['browsers', 'scan', 'workers']);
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

  it('e2e.yml paths are CODE_PATHS (the nightly "code changed" rule and the guard rely on it)', () => {
    expect(workflow('e2e.yml').on.pull_request?.paths).toEqual(CODE_PATHS);
    expect(workflow('e2e.yml').on.pull_request).not.toHaveProperty('paths-ignore');
  });

  it.each([
    ['apps/api/src/x.ts', true],
    ['.github/workflows/ci.yml', true],
    ['docs/api/quiz.yaml', true],
    ['docs/security/permissions.yaml', true],
    ['docs/security/notes.md', true],
    ['docs/runbooks/ci.md', false],
    ['docs/adr/x.yaml', false],
    ['README.md', false],
    ['apps/shell/README.md', false],
  ])('%s is code for e2e: %s', (file, code) => {
    expect(any(CODE_PATHS, [file])).toBe(code);
    expect(any(CODE_PATHS, ['docs/x.md', file])).toBe(code);
    expect(plan('nightly', [file]).e2e !== null).toBe(code);
  });

  it('the engines check out in the step, not from a workflow-level value', () => {
    const engines = workflow('engines.yml') as unknown as { env: Record<string, string> };
    expect(engines.env).not.toHaveProperty('COMMIT');
    const refs = Object.values(workflow('engines.yml').jobs)
      .flatMap((job) => job.steps)
      .filter((step) => step.uses?.startsWith('actions/checkout@'))
      .map((step) => step.with?.['ref']);
    expect(refs).toEqual(Array(3).fill('${{ github.event.pull_request.head.sha || github.sha }}'));
  });

  it('the label full-ci is handled in the PR run of e2e.yml; full-ci.yml only runs at night and by hand', () => {
    expect(Object.keys(workflow('full-ci.yml').on)).toEqual(['schedule', 'workflow_dispatch']);
    expect(workflow('e2e.yml').on.pull_request?.types).toEqual(['opened', 'synchronize', 'reopened']);
  });

  it('full-ci, engines and checks ask for no more than reading the repository; nothing may write actions', () => {
    const full = workflow('full-ci.yml');
    expect(full.permissions).toEqual({});
    expect(Object.fromEntries(Object.entries(full.jobs).map(([name, job]) => [name, job.permissions]))).toEqual({
      plan: { contents: 'read', actions: 'read' },
      result: {},
      e2e: { contents: 'read', 'pull-requests': 'read' },
      checks: { contents: 'read' },
    });
    // Only the job that reads a PR's label asks for more, and only to read.
    for (const [name, job] of Object.entries(workflow('e2e.yml').jobs)) {
      if (name === 'images') expect(job.permissions).toEqual({ contents: 'read', 'pull-requests': 'read' });
      else expect(Object.values(job.permissions ?? {}), name).not.toContain('write');
    }
    for (const name of ['e2e.yml', 'engines.yml', 'checks.yml', ...Object.values(CHECKS)]) {
      expect(workflow(name).permissions, name).toEqual({ contents: 'read' });
    }
    for (const name of readdirSync(path.join(root, '.github/workflows'))) {
      expect(readFileSync(path.join(root, '.github/workflows', name), 'utf8'), name).not.toMatch(/actions: write/);
    }
  });

  it('checks.yml calls each check of the plan under its own input', () => {
    const jobs = workflow('checks.yml').jobs;
    expect(Object.keys(jobs)).toEqual(Object.keys(CHECKS));
    for (const [name, file] of Object.entries(CHECKS)) {
      expect(jobs[name]).toMatchObject({ if: `inputs.${name}`, uses: `./.github/workflows/${file}` });
    }
  });

  it('ci-alert.yml watches every workflow that runs on main without a PR (weekly, by hand), Full CI and Coverage', () => {
    const watched = workflow('ci-alert.yml').on.workflow_run?.workflows ?? [];
    const names = ['coverage.yml', 'e2e.yml', 'full-ci.yml', ...Object.values(CHECKS)].map(
      (file) => workflow(file).name,
    );
    expect([...watched].sort()).toEqual(names.sort());
    // A job over its time limit ends the run as cancelled.
    expect(readFileSync(path.join(root, '.github/workflows/ci-alert.yml'), 'utf8')).toMatch(/"timed_out", "cancelled"/);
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
