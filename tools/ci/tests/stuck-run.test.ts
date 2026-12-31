// vitest.ci.ts: a server test run that no longer gets anywhere ends itself and names the files that hang (#974). A
// file that hangs in a way no vitest time limit sees (an endless synchronous loop) would otherwise run until the job
// is cancelled, and turbo would print nothing of the package.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { TestModule, TestSpecification } from 'vitest/node';
import { parse } from 'yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STUCK_LIMITS, StuckRunReporter } from '../../../vitest.ci.js';

const root = path.resolve(import.meta.dirname, '../../..');
const file = (name: string) => ({ relativeModuleId: name }) as TestModule;
const files = (count: number) => Array.from({ length: count }, () => ({}) as TestSpecification);

describe('StuckRunReporter', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const reporter = () => {
    const end = vi.fn<(report: string) => void>();
    const stuck = new StuckRunReporter({ silenceMs: 10_000, totalMs: 60_000, end });
    stuck.onInit();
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
    expect(report).toContain('tests/hangs.test.ts');
    expect(report).not.toContain('tests/done.test.ts');
    expect(report).toContain('1 of 3 files did not start');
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

  it('says so when no file is running, as in a hanging global setup or teardown', () => {
    const { end } = reporter();
    vi.advanceTimersByTime(11_000);
    expect(end.mock.calls[0]?.[0]).toContain('global setup or teardown');
  });
});

describe('the limits around the server tests', () => {
  const workflow = parse(readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8')) as {
    jobs: {
      tests: {
        'timeout-minutes': number;
        env: Record<string, string>;
        strategy: { matrix: { include: { part: string; order: string }[] } };
        steps: { name?: string; run?: string; 'timeout-minutes'?: string }[];
      };
    };
  };

  it('every test step has its own limit: after the run ends itself, before the job is cancelled', () => {
    const steps = workflow.jobs.tests.steps.filter((step) => step.name?.startsWith('Tests'));
    expect(steps).toHaveLength(3);
    for (const step of steps) {
      const minutes = /matrix\.part == 'server' && (\d+)/.exec(step['timeout-minutes'] ?? '')?.[1];
      expect(Number(minutes) * 60_000, step.name).toBeGreaterThanOrEqual(STUCK_LIMITS.totalMs + 60_000);
      expect(Number(minutes), step.name).toBeLessThan(workflow.jobs.tests['timeout-minutes']);
    }
  });

  it('the output of the server tests is written as it comes, so a stopped step leaves it behind', () => {
    expect(workflow.jobs.tests.env['TURBO_LOG_ORDER']).toBe('${{ matrix.order }}');
    const server = workflow.jobs.tests.strategy.matrix.include.find((part) => part.part === 'server');
    expect(server?.order).toBe('stream');
  });

  it('both server suites end a stuck run on CI', () => {
    for (const config of ['apps/api/vitest.config.mts', 'packages/service-kit/vitest.config.mts']) {
      expect(readFileSync(path.join(root, config), 'utf8'), config).toContain('serverSuite(');
    }
  });
});
