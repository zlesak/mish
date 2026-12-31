import { fileURLToPath } from 'node:url';
import { configDefaults, type ViteUserConfig } from 'vitest/config';
import type { Reporter, TestModule, TestSpecification } from 'vitest/node';

type TestOptions = NonNullable<ViteUserConfig['test']>;

const setupFile = fileURLToPath(new URL('./vitest.ci.setup.ts', import.meta.url));

/**
 * CI-aware timeouts for every jsdom / Testing Library suite (docs/development-guidelines.md, TS-08).
 * GitHub Actions runners are 2-4x slower than a developer machine, so with `CI` set (GitHub sets CI=true) tests get
 * `testTimeout` 20 s, `hookTimeout` 30 s and Testing Library `asyncUtilTimeout` 5 s (through the shared setup file).
 * Absolute wall-clock bounds inside tests use `ciMs()` from `@mish/service-kit/testing` (same factor, TS-08).
 * Without `CI` nothing changes, so a slow test is still noticed locally. Explicit per-file / per-test timeouts win.
 */
export function withCiTimeouts(test: TestOptions): TestOptions {
  const setupFiles = [setupFile, ...(test.setupFiles === undefined ? [] : [test.setupFiles].flat())];
  return { ...ciTimeouts(test), setupFiles };
}

/** Only the vitest part (no Testing Library setup): for node suites such as apps/api and @mish/service-kit. */
export function ciTimeouts(test: TestOptions): TestOptions {
  return process.env['CI'] ? { testTimeout: 20_000, hookTimeout: 30_000, ...test } : test;
}

/**
 * When a server test run counts as stuck (#974). `silenceMs`: no test, hook or file has moved on for this long; it
 * is above the longest hook limit (120 s). `totalMs`: the run as a whole, above the slowest usual one (under 7 min)
 * and below the step's own limit in ci.yml.
 */
export const STUCK_LIMITS = { silenceMs: 180_000, totalMs: 540_000 };

/**
 * Ends a run that gets nowhere and names the files that started and did not end. It runs in the main process, so it
 * also sees a worker that is blocked for good in synchronous code, which no vitest time limit does. Turbo prints a
 * package's output only when the package ends: the run has to end itself for the log to be written.
 */
export class StuckRunReporter implements Reporter {
  private readonly running = new Map<string, number>();
  private total = 0;
  private ended = 0;
  private lastProgress = 0;

  constructor(
    private readonly options: { silenceMs: number; totalMs: number; end: (report: string) => void } = {
      ...STUCK_LIMITS,
      // Exiting closes the channel to vitest's watchdog process, which then kills the blocked workers.
      end: (report) => process.stderr.write(report, () => process.exit(1)),
    },
  ) {}

  onInit(): void {
    const { silenceMs, totalMs, end } = this.options;
    const startedAt = Date.now();
    this.lastProgress = startedAt;
    const timer = setInterval(() => {
      const now = Date.now();
      const silent = now - this.lastProgress >= silenceMs;
      if (!silent && now - startedAt < totalMs) return;
      clearInterval(timer);
      end(
        this.report(silent ? `no progress for ${silenceMs / 1000} s` : `still running after ${totalMs / 1000} s`, now),
      );
    }, 1000);
    // The check must not keep a finished run alive.
    timer.unref();
  }

  onTestRunStart(specifications: readonly TestSpecification[]): void {
    this.total = specifications.length;
    this.ended = 0;
  }

  onTestModuleQueued(testModule: TestModule): void {
    this.running.set(testModule.relativeModuleId, Date.now());
    this.progress();
  }

  onTestModuleStart(): void {
    this.progress();
  }

  onHookStart(): void {
    this.progress();
  }

  onHookEnd(): void {
    this.progress();
  }

  onTestCaseReady(): void {
    this.progress();
  }

  onTestCaseResult(): void {
    this.progress();
  }

  onTestModuleEnd(testModule: TestModule): void {
    if (this.running.delete(testModule.relativeModuleId)) this.ended += 1;
    this.progress();
  }

  private progress(): void {
    this.lastProgress = Date.now();
  }

  private report(reason: string, now: number): string {
    const files = [...this.running].map(([name, since]) => `  ${name} (for ${Math.round((now - since) / 1000)} s)`);
    return [
      '',
      `Stuck test run: ${reason}. Ending it.`,
      files.length > 0
        ? `Files that started and did not end:\n${files.join('\n')}`
        : 'No test file is running: the hang is in the global setup or teardown, or between files.',
      `${this.total - this.ended - this.running.size} of ${this.total} files did not start.`,
      '',
    ].join('\n');
  }
}

/** The two server suites (apps/api, @mish/service-kit): the CI timeouts and, on CI, the end of a stuck run. */
export function serverSuite(test: TestOptions): TestOptions {
  if (!process.env['CI']) return test;
  return ciTimeouts({ reporters: [...configDefaults.reporters, new StuckRunReporter()], ...test });
}
