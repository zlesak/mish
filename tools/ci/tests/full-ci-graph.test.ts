// Which jobs run for each kind of run (#942), evaluated from the workflow files (workflow-sim.ts): every heavy job runs
// exactly once, nothing that runs elsewhere is missing, and `Full CI result` follows every planned part.
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAll, type Scenario } from './workflow-sim';

const root = path.resolve(import.meta.dirname, '../../..');
const ran = (scenario: Scenario) =>
  runAll(root, scenario)
    .filter((check) => check.result !== 'skipped')
    .map((check) => check.name)
    .sort();
const skipped = (scenario: Scenario) =>
  runAll(root, scenario)
    .filter((check) => check.result === 'skipped')
    .map((check) => check.name)
    .sort();
const result = (scenario: Scenario) => runAll(root, scenario).find((check) => check.name === 'Full CI result')?.result;

const CHROMIUM = [
  'Release images',
  'E2E (chromium 1/3)',
  'E2E (chromium 2/3)',
  'E2E (chromium 3/3)',
  'E2E (perf 1/2)',
  'E2E (perf 2/2)',
  'E2E (chromium)',
];
const SCAN = 'Release images (mish-app, mish-web) and SBOM';
const ENGINES = [
  'E2E (firefox 1/2)',
  'E2E (firefox 2/2)',
  'E2E (webkit 1/3)',
  'E2E (webkit 2/3)',
  'E2E (webkit 3/3)',
  'E2E (engine reports)',
  'E2E (authz)',
];
const STORYBOOKS = [
  'Storybook axe and visual regression',
  '3D viewer axe and WebGL render',
  'Content reader axe and reflow',
];
const SECURITY = ['Dependencies (pnpm-lock.yaml)', 'Third-party images of infra/compose.yaml'];
const BACKUP = 'Seed → backup → down -v → restore → counts match';

const code: Scenario = { event: 'pull_request', files: ['apps/api/src/main.ts'] };
const labelled: Scenario = { ...code, labels: ['full-ci'] };

describe('jobs of a PR', () => {
  it('without the label: chromium only, and the heavy rest shows as three skipped entries and the scan', () => {
    expect(ran(code)).toEqual([...CHROMIUM].sort());
    expect(skipped(code)).toEqual(['Checks', 'Engines', 'Full CI result', SCAN].sort());
  });

  it('docs only: nothing of the heavy workflows, with or without the label', () => {
    const docs: Scenario = { event: 'pull_request', files: ['docs/x.md'] };
    expect(ran(docs)).toEqual([]);
    expect(ran({ ...docs, labels: ['full-ci'] })).toEqual([]);
  });

  it('a fork gets the same with the label as without it', () => {
    expect(ran({ ...labelled, fork: true })).toEqual(ran(code));
    expect(skipped({ ...labelled, fork: true })).toEqual(skipped(code));
  });

  it('with the label: everything once, on one build of the images', () => {
    const names = ran(labelled);
    const prefix = (name: string) => name.split(' / ').at(-1)!;
    expect(names.map(prefix).sort()).toEqual(
      [...CHROMIUM, SCAN, ...ENGINES, ...STORYBOOKS, ...SECURITY, BACKUP, 'Full CI result'].sort(),
    );
    expect(
      names
        .filter((name) => name.startsWith('Engines / '))
        .map(prefix)
        .sort(),
    ).toEqual([...ENGINES].sort());
    expect(skipped(labelled)).toEqual([]);
  });

  it('with the label: a Storybook, scan or backup test the PR paths start is not started a second time', () => {
    const scenario: Scenario = { ...labelled, files: ['packages/ui/src/x.ts', 'infra/compose.yaml'] };
    const names = ran(scenario);
    for (const name of [...STORYBOOKS, ...SECURITY, BACKUP]) {
      expect(
        names.filter((check) => check.split(' / ').at(-1) === name),
        name,
      ).toEqual([name]);
    }
    // What is left out of the call shows as skipped under a name that says why.
    expect(skipped(scenario)).toEqual(['Checks']);
    const some = skipped({ ...labelled, files: ['packages/content/src/x.ts'] });
    expect(some).toEqual(['Checks / Content Storybook, unless its paths start it']);
  });

  it('no job of a PR shows an unfilled expression in its name', () => {
    for (const scenario of [code, labelled, { ...code, fork: true }]) {
      for (const check of runAll(root, scenario)) expect(check.name).not.toContain('${{');
    }
  });
});

describe('night and manual run', () => {
  it('the night after a code change: every engine on main, authz, no trivy', () => {
    const names = ran({ event: 'schedule', files: ['apps/api/src/main.ts'] });
    expect(names).toEqual(
      ['Plan full CI', ...[...CHROMIUM, ...ENGINES.map((n) => `Engines / ${n}`)].map((n) => `E2E / ${n}`)].sort(),
    );
  });

  it('the night after a lockfile change adds the Storybooks', () => {
    const names = ran({ event: 'schedule', files: ['pnpm-lock.yaml'] }).map((name) => name.split(' / ').at(-1));
    expect(names).toEqual(expect.arrayContaining(STORYBOOKS));
    for (const name of [...SECURITY, BACKUP, SCAN]) expect(names).not.toContain(name);
  });

  it('a quiet night or docs only runs the plan alone', () => {
    expect(ran({ event: 'schedule', files: [] })).toEqual(['Plan full CI']);
    expect(ran({ event: 'schedule', files: ['docs/x.md'] })).toEqual(['Plan full CI']);
  });

  it('a manual run: the other engines, authz, trivy, the Storybooks, the scan and the backup test', () => {
    const names = ran({ event: 'workflow_dispatch' }).map((name) => name.split(' / ').at(-1)!);
    expect(names.sort()).toEqual(
      ['Plan full CI', 'Release images', SCAN, ...ENGINES, ...STORYBOOKS, ...SECURITY, BACKUP].sort(),
    );
  });
});

describe('Full CI result runs whatever happens to the parts', () => {
  it.each(['failure', 'cancelled'] as const)('also when a part ended %s', (bad) => {
    for (const name of ['Release images', 'E2E (chromium)', 'Engines / E2E (webkit 2/3)']) {
      expect(result({ ...labelled, results: { [name]: bad } }), name).not.toBe('skipped');
    }
  });
});
