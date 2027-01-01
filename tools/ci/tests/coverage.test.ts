// The nightly test coverage (coverage.yml, #536): which packages and sources count, and when a run is red. The last
// part runs vitest for real on a throwaway package.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { serverSuite, STUCK_LIMITS, StuckRunReporter } from '../../../vitest.ci';
import {
  DEADLINE_MINUTES,
  measureAll,
  outcome,
  PACKAGE_MS,
  runPackage,
  select,
  table,
  workspaces,
} from '../coverage.mjs';
import { readWorkflow } from './workflow-sim';

const root = path.resolve(import.meta.dirname, '../../..');

describe('packages', () => {
  const all = workspaces(root);

  it('every app and package with tests, not the tools or the e2e suite', () => {
    const names = all.map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining(['@mish/api', '@mish/service-kit', '@mish/shell', '@mish/quiz-core']));
    expect(all.filter((entry) => !/^(apps|packages)\//.test(entry.dir))).toEqual([]);
  });

  it('one package by its name, with or without the scope', () => {
    expect(select(all, ['quiz-core']).map((entry) => entry.dir)).toEqual(['packages/quiz-core']);
    expect(select(all, ['@mish/shell']).map((entry) => entry.dir)).toEqual(['apps/shell']);
    expect(select(all, [])).toEqual(all);
    expect(() => select(all, ['nothing'])).toThrow(/unknown package: nothing/);
  });
});

describe('when a run is red', () => {
  const good = { tests: 'passed', report: true, exitCode: 0 } as const;

  it.each([
    ['passed', good],
    ['failed', { ...good, tests: 'failed', exitCode: 1 }],
    ['failed', { ...good, tests: 'failed', report: false }],
    // The run ended itself (stuck) or crashed: nothing says the tests passed.
    ['failed', { ...good, tests: undefined, report: false, exitCode: 1 }],
    ['no report', { ...good, report: false, exitCode: 1 }],
    ['failed', { ...good, exitCode: 1 }],
  ] as const)('%s: %o', (expected, run) => {
    expect(outcome(run)).toBe(expected);
  });

  it('the table names the numbers and says which package has none', () => {
    const pct = (value: number) => ({ total: 4, covered: 3, skipped: 0, pct: value });
    const total = { lines: pct(75), statements: pct(70), branches: pct(50), functions: pct(25) };
    const text = table([
      { name: '@mish/a', outcome: 'passed', files: 3, untouched: 1, total },
      { name: '@mish/b', outcome: 'no report' },
    ]);
    expect(text).toContain('| @mish/a | 75 % (3/4) | 70 % | 50 % | 25 % | 3 | 1 | passed |');
    expect(text).toContain('| @mish/b | – | – | – | – | – | – | no report |');
  });
});

describe('the deadline of the whole run', () => {
  const chosen = ['a', 'b', 'c'].map((name) => ({ name, dir: `packages/${name}` }));

  function measure(deadline: number, takes: number) {
    let clock = 0;
    const limits: number[] = [];
    const added: string[] = [];
    const rows = measureAll(chosen, {
      deadline,
      now: () => clock,
      run: (_entry, limit) => {
        limits.push(limit);
        clock += Math.min(takes, limit);
        return { outcome: 'passed' };
      },
      add: (row) => added.push(`${row.name}: ${row.outcome} at ${clock}`),
    });
    return { rows, limits, added };
  }

  it('a package gets its own limit or what is left; those not reached are in the table as not run', () => {
    const { rows, limits, added } = measure(PACKAGE_MS + 1000, PACKAGE_MS);
    expect(limits).toEqual([PACKAGE_MS, 1000]);
    expect(rows.map((row) => row.outcome)).toEqual(['passed', 'passed', 'not run']);
    // Each row is handed on as soon as it is known.
    expect(added).toEqual([
      `a: passed at ${PACKAGE_MS}`,
      `b: passed at ${PACKAGE_MS + 1000}`,
      `c: not run at ${PACKAGE_MS + 1000}`,
    ]);
    expect(table(rows)).toContain('| c | – | – | – | – | – | – | not run |');
  });

  it('a run that gets nowhere near it runs everything', () => {
    expect(measure(10 * PACKAGE_MS, 5).rows.map((row) => row.outcome)).toEqual(['passed', 'passed', 'passed']);
  });
});

describe('coverage.yml', () => {
  const workflow = readWorkflow(root, 'coverage.yml');
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps) as {
    uses?: string;
    with?: Record<string, unknown>;
    'continue-on-error'?: boolean;
  }[];

  it('runs at night and by hand only, reading the repository', () => {
    expect(Object.keys(workflow.on)).toEqual(['schedule', 'workflow_dispatch']);
    expect((workflow as unknown as { permissions: unknown }).permissions).toEqual({ contents: 'read' });
  });

  it('ends by itself with time left for the table and the upload, before GitHub cancels it', () => {
    // A cancelled run of a single job opens no issue (ci-alert.yml).
    const limit = (Object.values(workflow.jobs)[0] as unknown as { 'timeout-minutes': number })['timeout-minutes'];
    expect(DEADLINE_MINUTES).toBeLessThanOrEqual(limit - 8);
  });

  it('keeps the details for two weeks, and a failed upload is not a red run', () => {
    const upload = steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.with).toMatchObject({ path: 'coverage/', 'retention-days': 14 });
    expect(upload).toMatchObject({ 'continue-on-error': true });
  });
});

describe('a run of one package', { timeout: 120_000 }, () => {
  const made: string[] = [];
  afterAll(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });

  function fixture(testBody: string) {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'mish-coverage-')));
    made.push(dir);
    symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'));
    const files = {
      'package.json': '{"type":"module"}',
      'src/used.ts': 'export const used = (): number => 1;\n',
      'src/untouched.ts': 'export const untouched = (): number => 2;\n',
      'src/types.d.ts': 'declare const version: string;\n',
      'src/a.stories.tsx': 'export const Story = () => null;\n',
      'src/generated/client.ts': 'export const client = (): number => 3;\n',
      'src/testing/fake.ts': 'export const fake = (): number => 4;\n',
      'tests/used.test.ts': `import { mkdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import { used } from '../src/used';
it('used', () => {
  ${testBody}
});
`,
    };
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    }
    return { dir, reports: path.join(dir, 'out') };
  }

  it('counts the files no test touches; leaves out generated code, stories, types and test helpers', () => {
    const { dir, reports } = fixture('expect(used()).toBe(1);');
    const run = runPackage(dir, reports);
    expect(run).toMatchObject({ outcome: 'passed', files: 2, untouched: 1 });
    expect(run.total?.lines).toMatchObject({ total: 2, covered: 1 });
    expect(existsSync(path.join(reports, 'index.html'))).toBe(true);
    const summary = readFileSync(path.join(reports, 'coverage-summary.json'), 'utf8');
    expect(summary).not.toMatch(/stories|generated|testing|types\.d/);
  });

  it('a failing test is red, with its numbers', () => {
    const { dir, reports } = fixture('expect(used()).toBe(2);');
    expect(runPackage(dir, reports)).toMatchObject({ outcome: 'failed', files: 2 });
  });

  it('a run cut at its time limit is red', () => {
    const { dir, reports } = fixture('expect(used()).toBe(1);');
    expect(runPackage(dir, reports, [], 1)).toMatchObject({ outcome: 'failed' });
  });

  it('a report that cannot be written is not a failed test', () => {
    const { dir, reports } = fixture('expect(used()).toBe(1);');
    writeFileSync(
      path.join(dir, 'tests/used.test.ts'),
      readFileSync(path.join(dir, 'tests/used.test.ts'), 'utf8').replace(
        'expect(used()).toBe(1);',
        `mkdirSync(${JSON.stringify(path.join(reports, 'coverage-summary.json'))}, { recursive: true });\n  expect(used()).toBe(1);`,
      ),
    );
    expect(runPackage(dir, reports)).toMatchObject({ outcome: 'no report' });
  });
});

describe('the limit of a stuck server run', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['', STUCK_LIMITS.totalMs],
    ['1', 2 * STUCK_LIMITS.totalMs],
  ])('with MISH_COVERAGE=%j the run as a whole has %i ms', (coverage, totalMs) => {
    vi.stubEnv('CI', 'true');
    vi.stubEnv('MISH_COVERAGE', coverage);
    const reporters = serverSuite('api', {}).reporters as unknown[];
    const stuck = reporters.find((reporter) => reporter instanceof StuckRunReporter);
    expect((stuck as unknown as { options: { totalMs: number } }).options.totalMs).toBe(totalMs);
  });
});
