// vitest.ci.ts: a server test run that no longer gets anywhere ends itself and names the files that hang (#974). A
// file that hangs in a way no vitest time limit sees (an endless synchronous loop) would otherwise run until the job
// is cancelled, and turbo would print nothing of the package.
import { spawnSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { TestCase, TestModule, TestSpecification, Vitest } from 'vitest/node';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STUCK_LIMITS, StuckRunReporter } from '../../../vitest.ci.js';

const root = path.resolve(import.meta.dirname, '../../..');
const file = (name: string) => ({ relativeModuleId: name }) as TestModule;
const vitestOf = (watch: boolean) => ({ config: { watch, root: '/repo/apps/api' } }) as Vitest;
const files = (count: number) => Array.from({ length: count }, () => ({}) as TestSpecification);

describe('StuckRunReporter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const reporter = (watch = false) => {
    const end = vi.fn<(report: string) => void>();
    const stuck = new StuckRunReporter({ silenceMs: 10_000, totalMs: 60_000, end });
    stuck.onInit(vitestOf(watch));
    stuck.onTestRunStart(files(3));
    return { stuck, end };
  };

  it('ends a silent run and names the files that started and did not end', () => {
    const { stuck, end } = reporter();
    stuck.onTestModuleQueued(file('tests/done.test.ts'));
    stuck.onTestModuleQueued(file('tests/hangs.test.ts'));
    stuck.onTestModuleEnd(file('tests/done.test.ts'));
    vi.advanceTimersByTime(9_000);
    expect(end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2_000);
    expect(end).toHaveBeenCalledOnce();
    const report = end.mock.calls[0]?.[0];
    expect(report).toContain('Stuck test run in api:');
    expect(report).toContain('tests/hangs.test.ts');
    expect(report).not.toContain('tests/done.test.ts');
    expect(report).toContain('1 of 3 files did not start');
  });

  it('says what was last heard of a file, which tests have not ended and why the first ones failed', () => {
    const { stuck, end } = reporter();
    const testModule = { type: 'module', relativeModuleId: 'tests/hangs.test.ts' };
    const testCase = (id: string, fullName: string, errors?: unknown[]) =>
      ({
        type: 'test',
        id,
        fullName,
        module: testModule,
        result: () => (errors ? { state: 'failed', errors } : { state: 'passed' }),
      }) as unknown as TestCase;
    stuck.onTestModuleQueued(testModule as TestModule);
    stuck.onTestModuleQueued(file('tests/silent.test.ts'));
    const long = testCase('1', 'n'.repeat(300));
    stuck.onTestCaseReady(long);
    // Anything can be thrown, also something that is no error.
    for (const [id, errors] of [undefined, [null], [{}], [{ message: 5 }]].entries()) {
      const failing = testCase(`f${id}`, `throws ${id}`, errors ?? []);
      stuck.onTestCaseReady(failing);
      stuck.onTestCaseResult(failing);
    }
    vi.advanceTimersByTime(11_000);
    const report = end.mock.calls[0]?.[0];
    expect(report).toContain('last heard of 10 s ago: result of "throws 3"');
    expect(report).toContain(`started and not ended (1):\n      ${'n'.repeat(200)}\n`);
    expect(report).toContain('4 tests failed so far');
    expect(report).toContain('throws 1: \n');
    expect(report).toContain('tests/silent.test.ts (for 10 s)\n    nothing heard of its tests or hooks');
  });

  it('lets a run go on as long as tests keep finishing, but not past the total limit', () => {
    const { stuck, end } = reporter();
    stuck.onTestModuleQueued(file('tests/endless.test.ts'));
    for (let second = 0; second < 55; second += 5) {
      vi.advanceTimersByTime(5_000);
      stuck.onTestCaseResult();
    }
    expect(end).not.toHaveBeenCalled();
    vi.advanceTimersByTime(6_000);
    expect(end).toHaveBeenCalledOnce();
    expect(end.mock.calls[0]?.[0]).toContain('tests/endless.test.ts');
  });

  it('leaves a watching run alone, which waits for changes', () => {
    const { end } = reporter(true);
    vi.advanceTimersByTime(120_000);
    expect(end).not.toHaveBeenCalled();
  });

  it('says so when no file is running, as in a hanging global setup or teardown', () => {
    const { end } = reporter();
    vi.advanceTimersByTime(11_000);
    expect(end.mock.calls[0]?.[0]).toContain('global setup or teardown');
  });
});

describe('the way a stuck run ends', () => {
  it('writes the whole report and exits with a failure', () => {
    const script = `
      const { StuckRunReporter } = await import('${pathToFileURL(path.join(root, 'vitest.ci.ts')).href}');
      new StuckRunReporter({ silenceMs: 1, totalMs: 1000 }).onInit({ config: { watch: false, root: 'apps/api' } });
      setTimeout(() => process.exit(0), 10_000);
    `;
    const child = spawnSync(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', script], {
      encoding: 'utf8',
      timeout: 20_000,
    });
    expect(child.stderr).toContain('Stuck test run in api: no progress');
    expect(child.stderr).toContain('files did not start.\n');
    expect(child.status).toBe(1);
  });
});

describe('the limits around the server tests', () => {
  const workflow = parse(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: {
      tests: {
        'timeout-minutes': number;
        strategy: { matrix: { include: { part: string; output: string }[] } };
        steps: { name?: string; run?: string; 'timeout-minutes'?: number }[];
      };
    };
  };

  it('every test step has its own limit: after the run ends itself, before the job is cancelled', () => {
    const steps = workflow.jobs.tests.steps.filter((step) => step.name?.startsWith('Tests'));
    expect(steps).toHaveLength(3);
    for (const step of steps) {
      const minutes = step['timeout-minutes'];
      expect(Number(minutes) * 60_000, step.name).toBeGreaterThanOrEqual(STUCK_LIMITS.totalMs + 60_000);
      expect(Number(minutes), step.name).toBeLessThan(workflow.jobs.tests['timeout-minutes']);
    }
  });

  // A prefix before `::error` would keep GitHub from annotating a failed test.
  it('the output of the server tests is written as it comes and unprefixed, the other parts as usual', () => {
    for (const step of workflow.jobs.tests.steps.filter((s) => s.name?.startsWith('Tests'))) {
      expect(step.run, step.name).toContain('${{ matrix.output }}');
    }
    for (const { part, output } of workflow.jobs.tests.strategy.matrix.include) {
      expect(output, part).toBe(part === 'server' ? '--log-order=stream --log-prefix=none' : '');
    }
  });

  it('no time limit of a server test or hook reaches the silence that ends a run', () => {
    const sources = globSync(['{apps/api,packages/service-kit}/{tests/**/*.ts,vitest.config.mts}', 'vitest.ci.ts'], {
      cwd: root,
    });
    const limits = sources.flatMap((source) =>
      [...readFileSync(path.join(root, source), 'utf8').matchAll(/(?:testTimeout|hookTimeout): ([\d_]+)/g)].map(
        (match) => ({ source, ms: Number(match[1]!.replaceAll('_', '')) }),
      ),
    );
    expect(limits.length).toBeGreaterThan(5);
    expect(limits.filter(({ ms }) => ms >= STUCK_LIMITS.silenceMs)).toEqual([]);
  });

  it('both server suites end a stuck run on CI', () => {
    for (const config of ['apps/api/vitest.config.mts', 'packages/service-kit/vitest.config.mts']) {
      expect(readFileSync(path.join(root, config), 'utf8'), config).toContain('serverSuite(');
    }
  });
});
