// tools/ci/expected-checks.mjs: the check names the merge guard requires for a PR, derived from its changed files.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALWAYS_ON_PR,
  CONDITIONS,
  DISPATCHED_ONLY,
  expectedChecks,
  filesFromJson,
  fullCiChecks,
  jobNames,
  readWorkflow,
  workflowFiles,
} from '../expected-checks.mjs';

const script = path.resolve(import.meta.dirname, '../expected-checks.mjs');
// `Lint, typecheck, test, build` sums up the parts before it (the check of the branch ruleset).
const BASE = [
  'Lint, typecheck, build',
  'Tests (server)',
  'Tests (chapters and quizzes)',
  'Tests (models and courses)',
  'Tests (rest)',
  'Lint, typecheck, test, build',
  'Secret scan (KD-05)',
  'Dependency review',
];
// #336: three chromium shards and two perf halves in parallel; `E2E (chromium)` sums them up (the check of the branch ruleset).
const E2E = [
  'Release images',
  'E2E (chromium 1/3)',
  'E2E (chromium 2/3)',
  'E2E (chromium 3/3)',
  'E2E (perf 1/2)',
  'E2E (perf 2/2)',
  'E2E (chromium)',
];
const SCAN = 'Release images (mish-app, mish-web) and SBOM';
const checks = (...files: string[]) => expectedChecks(files).checks;

describe('expected checks of a PR', () => {
  it('a docs-only PR needs only the CI checks (e2e has paths-ignore for docs)', () => {
    expect(checks('docs/runbooks/ci.md', 'README.md')).toEqual(BASE);
  });

  it('a backend change needs CI and e2e in chromium, without trivy', () => {
    expect(checks('apps/api/src/main.ts')).toEqual([...BASE, ...E2E]);
  });

  it('a @mish/ui change adds the three Storybooks and MF checks', () => {
    const result = checks('packages/ui/src/button.tsx');
    expect(result).toEqual(
      expect.arrayContaining([
        ...BASE,
        ...E2E,
        'Release build and MF-01',
        'Storybook axe and visual regression',
        '3D viewer axe and WebGL render',
        'Content reader axe and reflow',
      ]),
    );
    expect(result).not.toContain(SCAN);
  });

  it('a lockfile change adds trivy of our images, the security scan and MF checks, and advises full-ci', () => {
    const result = expectedChecks(['pnpm-lock.yaml']);
    expect(result.checks).toEqual(
      expect.arrayContaining([
        SCAN,
        'Dependencies (pnpm-lock.yaml)',
        'Third-party images of infra/compose.yaml',
        'Release build and MF-01',
      ]),
    );
    expect(result.checks).not.toContain('Storybook axe and visual regression');
    expect(result.fullCiAdvised).toBe(true);
  });

  it('a contract change adds Spectral and the permission matrix', () => {
    expect(checks('docs/api/quiz.yaml').sort()).toEqual([...BASE, 'Spectral (OpenAPI)', 'Matrix vs. contracts'].sort());
  });

  it('a compose change adds the backup → restore test and trivy', () => {
    expect(checks('infra/compose.yaml')).toEqual(
      expect.arrayContaining(['Seed → backup → down -v → restore → counts match', SCAN]),
    );
  });

  it('never expects the full-ci jobs without the label (they are skipped)', () => {
    const result = checks('apps/api/src/main.ts', 'pnpm-lock.yaml');
    for (const job of ['Plan full CI', 'Dispatch full CI', 'Full CI result']) expect(result).not.toContain(job);
  });

  it('--full-ci requires the one check full-ci.yml reports on the PR, not the dispatched jobs (they never show there)', () => {
    expect(fullCiChecks()).toEqual(['Full CI result']);
    const result = expectedChecks(['apps/api/src/main.ts'], { fullCi: true }).checks;
    expect(result).toEqual([...BASE, ...E2E, 'Full CI result']);
    for (const dispatched of ['E2E (firefox)', 'E2E (webkit)', 'Dispatch full CI'])
      expect(result).not.toContain(dispatched);
  });

  it('the one required e2e check stays `E2E (chromium)`, the job that needs the shards and perf (#336)', () => {
    const jobs = readWorkflow('e2e.yml').jobs as Record<string, { name?: string; needs?: string[] }>;
    const named = Object.entries(jobs).filter(([, job]) => job.name === 'E2E (chromium)');
    expect(named.map(([key]) => key)).toEqual(['e2e']);
    expect(named[0]![1].needs).toEqual(expect.arrayContaining(['chromium', 'perf']));
  });

  it('job names fill in every matrix variable: the engines of the run, other keys from the literal list', () => {
    const job = { name: 'X (${{ matrix.browser }} ${{ matrix.shard }}/2)', strategy: { matrix: { shard: [1, 2] } } };
    expect(jobNames(job, 'x', ['chromium', 'webkit'])).toEqual([
      'X (chromium 1/2)',
      'X (chromium 2/2)',
      'X (webkit 1/2)',
      'X (webkit 2/2)',
    ]);
    expect(jobNames({ name: 'Plain' }, 'p', ['chromium'])).toEqual(['Plain']);
    expect(jobNames({}, 'key', ['chromium'])).toEqual(['key']);
    expect(() =>
      jobNames({ name: 'Y (${{ matrix.shard }})', strategy: { matrix: { shard: '${{ x }}' } } }, 'y', []),
    ).toThrow(/not a literal list/);
  });

  it('a change of the CI itself requires full-ci (fullCiRequired), other PRs do not', () => {
    for (const file of ['.github/workflows/full-ci.yml', 'tools/ci/expected-checks.mjs', 'renovate.json']) {
      const result = expectedChecks([file]);
      expect(result.fullCiRequired, file).toBe(true);
      expect(result.fullCiAdvised, file).toBe(false);
    }
    expect(expectedChecks(['pnpm-lock.yaml']).fullCiRequired).toBe(false);
    expect(expectedChecks(['apps/api/src/main.ts']).fullCiRequired).toBe(false);
  });

  it('a rename out of a protected path is caught with `git diff --no-renames`, and missed without it', () => {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
    const repo = mkdtempSync(path.join(tmpdir(), 'rename-'));
    try {
      git(repo, 'init', '-q', '-b', 'main');
      mkdirSync(path.join(repo, '.github/workflows'), { recursive: true });
      mkdirSync(path.join(repo, 'docs'));
      writeFileSync(path.join(repo, '.github/workflows/sec.yml'), 'name: Sec\n'.repeat(20));
      git(repo, 'add', '.');
      git(repo, 'commit', '-qm', 'base');
      git(repo, 'checkout', '-qb', 'pr');
      git(repo, 'mv', '.github/workflows/sec.yml', 'docs/sec.yml');
      git(repo, 'commit', '-qm', 'move');
      const cli = (input: string, ...args: string[]) =>
        (
          JSON.parse(execFileSync('node', [script, ...args], { input, encoding: 'utf8' })) as {
            fullCiRequired: boolean;
          }
        ).fullCiRequired;
      expect(cli(git(repo, 'diff', '--name-only', '--no-renames', 'main...pr'))).toBe(true);
      expect(cli(git(repo, 'diff', '--name-only', '--find-renames', 'main...pr'))).toBe(false); // why the flag is needed
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it('--files-json reads the API `pulls/<N>/files` and uses previous_filename of a rename (also several pages)', () => {
    const page1 = JSON.stringify([{ filename: 'docs/sec.yml', previous_filename: '.github/workflows/sec.yml' }]);
    const page2 = JSON.stringify([{ filename: 'apps/api/x.ts', status: 'modified' }, 'README.md']);
    expect(filesFromJson(`${page1}${page2}`)).toEqual([
      'docs/sec.yml',
      '.github/workflows/sec.yml',
      'apps/api/x.ts',
      'README.md',
    ]);
    const out = (input: string) =>
      JSON.parse(execFileSync('node', [script, '--files-json'], { input, encoding: 'utf8' })) as {
        fullCiRequired: boolean;
      };
    expect(out(page1).fullCiRequired).toBe(true);
    expect(out(page2).fullCiRequired).toBe(false);
    expect(() => filesFromJson('')).toThrow(/empty/);
    expect(() => filesFromJson('[{"name":"x"}]')).toThrow(/entries/);
  });

  it('the documented commands carry --no-renames', () => {
    const header = readFileSync(script, 'utf8');
    const runbook = readFileSync(path.resolve(import.meta.dirname, '../../../docs/runbooks/ci.md'), 'utf8');
    for (const text of [header, runbook])
      expect(text).toMatch(/git diff --name-only --no-renames origin\/main\.\.\.HEAD/);
  });

  it('the CLI reads files from stdin and prints JSON', () => {
    const out = execFileSync('node', [script, '--full-ci'], { input: 'docs/x.md\n', encoding: 'utf8' });
    const parsed = JSON.parse(out) as {
      checks: string[];
      fullCiAdvised: boolean;
      fullCiRequired: boolean;
    };
    expect(parsed.checks).toEqual([...BASE, 'Full CI result']);
    expect(parsed.fullCiAdvised).toBe(false);
    expect(parsed.fullCiRequired).toBe(false);
    const ci = execFileSync('node', [script], { input: '.github/workflows/ci.yml\n', encoding: 'utf8' });
    expect((JSON.parse(ci) as { fullCiRequired: boolean }).fullCiRequired).toBe(true);
  });
});

describe('agreement with the workflows', () => {
  it('every conditional job of a PR workflow has a known condition (a new `if:` must be classified)', () => {
    const conditional = workflowFiles().flatMap((file) => {
      const workflow = readWorkflow(file);
      if (!('pull_request' in workflow.on)) return [];
      return Object.entries(workflow.jobs)
        .filter(([, job]) => job.if)
        .map(([key]) => `${file}/${key}`);
    });
    expect(conditional.sort()).toEqual([...Object.keys(CONDITIONS), ...ALWAYS_ON_PR, ...DISPATCHED_ONLY].sort());
  });

  it('e2e.yml/authz runs only when the plan sets authz, and the plan sets it only on workflow_dispatch', () => {
    const e2e = readWorkflow('e2e.yml');
    expect(e2e.jobs.authz?.if).toBe("needs.images.outputs.authz == 'true'");
    const images = e2e.jobs.images as unknown as {
      outputs: Record<string, string>;
      steps: { id?: string; run?: string }[];
    };
    expect(images.outputs.authz).toBe('${{ steps.plan.outputs.authz }}');
    const plan = images.steps.find((s) => s.id === 'plan');
    const line = plan?.run?.split('\n').find((l) => l.trim().startsWith('authz='));
    expect(plan?.run).toContain('echo "authz=$authz"');
    expect(line).toBeDefined();
    const authz = (event: string, browsers: string) =>
      execFileSync(
        'bash',
        ['-c', `set -euo pipefail; EVENT="$1"; browsers="$2"; ${line!.trim()}; echo "$authz"`, '_', event, browsers],
        {
          encoding: 'utf8',
        },
      ).trim();
    expect(authz('workflow_dispatch', '["firefox","webkit"]')).toBe('true');
    expect(authz('workflow_dispatch', '["chromium"]')).toBe('true');
    expect(authz('workflow_dispatch', '[]')).toBe('false');
    expect(authz('pull_request', '["chromium"]')).toBe('false');
    expect(authz('schedule', '[]')).toBe('false');
  });

  it('every job a PR can run is expected for some PR (all files changed, with full-ci)', () => {
    const all = expectedChecks(
      [
        'apps/api/src/x.ts',
        'packages/ui/x.ts',
        'packages/3d-viewer/x.ts',
        'packages/content/x.ts',
        'docs/api/x.yaml',
        'infra/backup/x.sh',
        'pnpm-lock.yaml',
      ],
      { fullCi: true },
    ).checks;
    const jobs = workflowFiles().flatMap((file) => {
      const workflow = readWorkflow(file);
      if (!('pull_request' in workflow.on) || file === 'full-ci.yml') return [];
      return Object.entries(workflow.jobs)
        .filter(([key]) => !DISPATCHED_ONLY.includes(`${file}/${key}`))
        .flatMap(([key, job]) => jobNames(job, key, ['chromium']));
    });
    for (const job of jobs) {
      expect(all, job).toContain(job);
    }
  });
});
