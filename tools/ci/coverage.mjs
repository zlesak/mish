#!/usr/bin/env node
// @ts-check
// Test coverage per package, without a threshold (coverage.yml at night, `pnpm coverage` locally;
// docs/runbooks/ci.md). Runs the tests of each app and package with V8 coverage over all of its `src/` and writes
// coverage/<package>/ (HTML and coverage-summary.json) and one table, also into the run's summary.
//
//   pnpm coverage [package ...] [--maxWorkers=<n>] [--deadline=<minutes>]     # no package: all of them
//
// The run ends by itself after the deadline, so that the table and the artifact are there; what it did not reach is
// `not run`. The exit code is 1 when tests fail or a package did not run. A report that cannot be made after passing tests only warns: it says nothing
// about the application.
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SCRIPT = path.join(import.meta.dirname, 'coverage.mjs');
const METRICS = /** @type {const} */ (['lines', 'statements', 'branches', 'functions']);

/** All sources count, also those no test loads. Generated code, type declarations, stories and test code do not. */
export const SOURCES = {
  include: ['src/**/*.{ts,tsx,mts}'],
  exclude: ['**/*.d.ts', '**/*.stories.{ts,tsx}', '**/generated/**', 'src/test/**', 'src/testing/**'],
};

/**
 * For the whole run, build included. Below the job's limit in coverage.yml (tested): a job over that limit is only
 * `cancelled`, which opens no issue, and leaves neither table nor artifact.
 */
export const DEADLINE_MINUTES = 50;
export const PACKAGE_MS = 25 * 60_000;

/** @typedef {{ name: string, dir: string }} Workspace */
/** @typedef {'passed' | 'failed' | 'no report' | 'not run'} Outcome */
/** @typedef {{ total: number, covered: number, pct: number | string }} Metric */
/** @typedef {Record<(typeof METRICS)[number], Metric>} Total */
/** @typedef {{ outcome: Outcome, files?: number, untouched?: number, total?: Total }} Run */

/**
 * The apps and packages that have tests. Tools and the e2e suite are not the application.
 * @param {string} root
 * @returns {Workspace[]}
 */
export function workspaces(root) {
  return globSync('{apps,packages}/*/package.json', { cwd: root })
    .sort()
    .flatMap((file) => {
      const manifest = /** @type {{ name: string, scripts?: { test?: string } }} */ (
        JSON.parse(readFileSync(path.join(root, file), 'utf8'))
      );
      return manifest.scripts?.test ? [{ name: manifest.name, dir: path.dirname(file) }] : [];
    });
}

/**
 * @param {Workspace[]} all
 * @param {string[]} wanted names, with or without `@mish/`; none means all
 */
export function select(all, wanted) {
  if (wanted.length === 0) return all;
  return wanted.map((name) => {
    const found = all.find((entry) => entry.name === name || entry.name === `@mish/${name}`);
    if (!found) throw new Error(`unknown package: ${name} (known: ${all.map((entry) => entry.name).join(', ')})`);
    return found;
  });
}

/**
 * @param {{ tests: string | undefined, report: boolean, exitCode: number | null }} run `tests` is undefined when the
 * run ended without saying how its tests went
 * @returns {Outcome}
 */
export function outcome({ tests, report, exitCode }) {
  if (tests !== 'passed') return 'failed';
  if (!report) return 'no report';
  return exitCode === 0 ? 'passed' : 'failed';
}

/** @param {(Run & { name: string })[]} rows */
export function table(rows) {
  const line = (/** @type {(string | number)[]} */ cells) => `| ${cells.join(' | ')} |`;
  return [
    line(['Package', 'Lines', 'Statements', 'Branches', 'Functions', 'Files', 'Files never run', 'Tests and report']),
    line(['---', '---:', '---:', '---:', '---:', '---:', '---:', '---']),
    ...rows.map(({ name, outcome: result, files, untouched, total }) =>
      line([
        name,
        total ? `${total.lines.pct} % (${total.lines.covered}/${total.lines.total})` : '–',
        ...METRICS.slice(1).map((metric) => (total ? `${total[metric].pct} %` : '–')),
        files ?? '–',
        untouched ?? '–',
        result,
      ]),
    ),
  ].join('\n');
}

/**
 * The tests of one package with coverage, in a process of its own: vitest reads the package's config from its
 * directory, and a run that ends itself or crashes does not take the others with it.
 * @param {string} dir
 * @param {string} reports
 * @param {string[]} [options] `--maxWorkers=<n>`
 * @param {number} [limit] milliseconds
 * @returns {Run}
 */
export function runPackage(dir, reports, options = [], limit = PACKAGE_MS) {
  rmSync(reports, { recursive: true, force: true });
  const scratch = mkdtempSync(path.join(tmpdir(), 'mish-coverage-run-'));
  const status = path.join(scratch, 'status.json');
  const env = /** @type {NodeJS.ProcessEnv} */ ({ ...process.env, MISH_COVERAGE: '1' });
  // Set when the caller is itself a test run.
  for (const name of Object.keys(env)) if (name.startsWith('VITEST')) delete env[name];
  try {
    const child = spawnSync(process.execPath, [SCRIPT, '--run', reports, status, ...options], {
      cwd: dir,
      env,
      stdio: 'inherit',
      timeout: limit,
      killSignal: 'SIGKILL',
    });
    const tests = existsSync(status)
      ? /** @type {{ tests: string }} */ (JSON.parse(readFileSync(status, 'utf8'))).tests
      : undefined;
    const numbers = readSummary(path.join(reports, 'coverage-summary.json'));
    return { outcome: outcome({ tests, report: numbers !== undefined, exitCode: child.status }), ...numbers };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * One package after another until the deadline.
 * @param {Workspace[]} chosen
 * @param {{
 *   deadline: number,
 *   run: (entry: Workspace, limit: number) => Run,
 *   add: (row: Run & { name: string }) => void,
 *   now?: () => number,
 * }} how `add` gets each row as soon as it is known
 */
export function measureAll(chosen, { deadline, run, add, now = Date.now }) {
  return chosen.map((entry) => {
    const left = deadline - now();
    /** @type {Run & { name: string }} */
    const row = { name: entry.name, ...(left > 0 ? run(entry, Math.min(PACKAGE_MS, left)) : { outcome: 'not run' }) };
    add(row);
    return row;
  });
}

/** @param {string} file */
function readSummary(file) {
  try {
    if (!statSync(file).isFile()) return undefined;
    const { total, ...files } = /** @type {Record<string, Total>} */ (JSON.parse(readFileSync(file, 'utf8')));
    if (!total) return undefined;
    const each = Object.values(files);
    return {
      total,
      files: each.length,
      untouched: each.filter(({ lines }) => lines.total > 0 && lines.covered === 0).length,
    };
  } catch {
    return undefined;
  }
}

/**
 * The child: vitest as `vitest run` starts it, plus coverage.
 * @param {string} reports
 * @param {string} status
 * @param {string[]} options
 */
async function runHere(reports, status, options) {
  const { startVitest } = await import('vitest/node');
  const workers = options.find((option) => option.startsWith('--maxWorkers='))?.split('=')[1];
  const vitest = await startVitest('test', [], {
    watch: false,
    ...(workers ? { maxWorkers: Number(workers) } : {}),
    coverage: {
      ...SOURCES,
      enabled: true,
      provider: 'v8',
      // In this order: the summary is there only when the rest of the report was written.
      reporter: ['html', 'json-summary'],
      reportsDirectory: reports,
      reportOnFailure: true,
    },
  });
  const modules = vitest.state.getTestModules();
  const failed =
    modules.length === 0 ||
    modules.some((module) => !module.ok()) ||
    vitest.state.getCountOfFailedTests() > 0 ||
    vitest.state.getUnhandledErrors().length > 0;
  writeFileSync(status, JSON.stringify({ tests: failed ? 'failed' : 'passed' }));
  process.exit(Number(process.exitCode ?? 0));
}

/** @param {string[]} args */
function main(args) {
  const start = Date.now();
  const flags = args.filter((arg) => arg.startsWith('--'));
  const options = flags.filter((arg) => arg.startsWith('--maxWorkers='));
  const minutes = Number(flags.find((arg) => arg.startsWith('--deadline='))?.split('=')[1] ?? DEADLINE_MINUTES);
  const deadline = start + minutes * 60_000;
  const chosen = select(
    workspaces(ROOT),
    args.filter((arg) => !flags.includes(arg)),
  );
  // The tests import the built packages they depend on.
  const build = spawnSync('pnpm', ['turbo', 'run', 'build', ...chosen.map(({ name }) => `--filter=${name}^...`)], {
    cwd: ROOT,
    stdio: 'inherit',
    timeout: minutes * 60_000,
  });
  if (build.status !== 0) process.exit(1);

  // Written row by row: what is measured stays in the run's summary even if this process does not end.
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  const write = (/** @type {string} */ text) => summary && appendFileSync(summary, `${text}\n`);
  write(`### Test coverage (no threshold)\n\n${table([])}`);

  const rows = measureAll(chosen, {
    deadline,
    run: ({ name, dir }, limit) => {
      console.log(`\n=== coverage: ${name}`);
      return runPackage(path.join(ROOT, dir), path.join(ROOT, 'coverage', path.basename(dir)), options, limit);
    },
    add: (row) => {
      write(table([row]).split('\n')[2] ?? '');
      // `::error` and `::warning` become annotations of the run on GitHub.
      const { name, outcome: result } = row;
      if (result === 'failed') console.log(`::error title=${name}::The tests failed or did not end.`);
      if (result === 'not run') console.log(`::error title=${name}::Not run: the deadline of the run passed.`);
      if (result === 'no report') console.log(`::warning title=${name}::Tests passed, no coverage report was made.`);
    },
  });

  console.log(`\n${table(rows)}\n\nDetails: coverage/<package>/index.html`);
  process.exitCode = rows.some((row) => row.outcome === 'failed' || row.outcome === 'not run') ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [first, reports, status, ...options] = process.argv.slice(2);
  if (first === '--run' && reports && status) await runHere(reports, status, options);
  else main(process.argv.slice(2));
}
