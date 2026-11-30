// tools/ci/expected-checks.mjs: the check names the merge guard requires for a PR, derived from its changed files.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALWAYS_ON_PR,
  CONDITIONS,
  expectedChecks,
  fullCiChecks,
  readWorkflow,
  workflowFiles,
} from '../expected-checks.mjs';

const script = path.resolve(import.meta.dirname, '../expected-checks.mjs');
const BASE = ['Lint, typecheck, test, build', 'Secret scan (KD-05)', 'Dependency review'];
const E2E = ['Release images', 'E2E (chromium)'];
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

  it('never expects the skipped dispatcher job', () => {
    expect(checks('apps/api/src/main.ts', 'pnpm-lock.yaml')).not.toContain('Dispatch full CI');
  });

  it('--full-ci adds the dispatched runs: firefox, webkit, trivy, Storybooks, security scan, backup', () => {
    expect(fullCiChecks()).toEqual(
      expect.arrayContaining([
        'Release images',
        'E2E (firefox)',
        'E2E (webkit)',
        SCAN,
        'Storybook axe and visual regression',
        '3D viewer axe and WebGL render',
        'Content reader axe and reflow',
        'Dependencies (pnpm-lock.yaml)',
        'Third-party images of infra/compose.yaml',
        'Seed → backup → down -v → restore → counts match',
      ]),
    );
    expect(expectedChecks(['apps/api/src/main.ts'], { fullCi: true }).checks).toContain('E2E (webkit)');
  });

  it('the CLI reads files from stdin and prints JSON', () => {
    const out = execFileSync('node', [script, '--full-ci'], { input: 'docs/x.md\n', encoding: 'utf8' });
    const parsed = JSON.parse(out) as { checks: string[]; fullCiAdvised: boolean };
    expect(parsed.checks).toEqual(expect.arrayContaining([...BASE, 'E2E (firefox)']));
    expect(parsed.fullCiAdvised).toBe(false);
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
    expect(conditional.sort()).toEqual([...Object.keys(CONDITIONS), ...ALWAYS_ON_PR].sort());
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
      return Object.entries(workflow.jobs).map(([key, job]) => job.name ?? key);
    });
    for (const job of jobs) {
      expect(all, job).toContain(job.replace('${{ matrix.browser }}', 'chromium'));
    }
  });
});
