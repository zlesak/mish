// The one e2e suite of MISH v1 (#15, W14). Two targets, the same tests:
//   BASE_URL=https://localhost:9543 pnpm e2e   the compose stack with a deployed release (CI: .github/workflows/e2e.yml,
//                                              locally: e2e/scripts/stack.sh, docs/runbooks/e2e.md); everything runs
//   pnpm e2e                                   the release in release/current served by a local static server with the
//                                              production CSP (no Keycloak, no API): tests tagged @stack are skipped
// Projects: `warm-up-<browser>` signs alice and bart in once (in that browser) before anything else (old system #60: the first Keycloak login after
// start is slow or discarded); `chromium` runs every spec, `firefox` and `webkit` the specs tagged @cross-browser (shell
// navigation, MF-06, the 3D scene: what differs between engines); `<browser>-bdd` runs the Czech features (sign-in and
// roles) in every browser; `perf` measures LCP/CLS on a quiet machine (Chromium only, network emulation and LCP need the
// DevTools protocol), in two halves perf-a and perf-b (#336, lib/perf-split.ts): locally after `chromium` and one half
// after the other (perf-b depends on perf-a; one perf test at a time, as the single serial project before), on CI one
// half per job on its own stack (E2E_PERF_ALONE=1 E2E_PERF_HALF=1), so nothing in the suite waits for perf.
// Before perf (as before #336) nothing stops a later project such as chromium-bdd from running next to it locally.
// CI (#336): the chromium suite runs in three shards (`--shard=N/3`, each on its own runner and stack); the shards and
// perf write a blob report each (E2E_BLOB=<name>) and the job `E2E (chromium)` merges them into the one HTML/JUnit/JSON
// report of the run (merge.config.ts).
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';
import { PERF_A } from './lib/perf-split';

export const RELEASE_PORT = 6010;
/** The compose stack's browser-facing URL; unset = local release server. */
const stack = process.env['BASE_URL'];
const ci = !!process.env['CI'];
/** A part of a CI run (a chromium shard, perf): one blob report `<E2E_BLOB>.zip` for `playwright merge-reports`
 * (merge.config.ts) instead of the reports. */
const blob = process.env['E2E_BLOB'];
/** perf without the suite: only the warm-up (sign-ins, seed) before it, not the whole `chromium` project. */
const perfAlone = !!process.env['E2E_PERF_ALONE'];
/** One perf half on its own (CI: a job per half, its own stack): perf-b does not wait for perf-a. */
const perfHalf = !!process.env['E2E_PERF_HALF'];

// Generates .features-gen/ from the Czech feature files (TS-02); `pnpm e2e` runs bddgen first. playwright-bdd needs
// its generated tests in a project whose testDir is this output, hence a `<browser>-bdd` project next to each browser.
const bddDir = defineBddConfig({
  features: 'features/*.feature',
  steps: ['steps/*.ts'],
  outputDir: '.features-gen',
  language: 'cs',
});

/** Full Chromium, not the headless shell: WebGL (SwiftShader on Linux) for the 3D routes. */
const chromium = { ...devices['Desktop Chrome'], channel: 'chromium' };
const notOnLocalServer = stack ? undefined : /@stack/;
const browsers = [
  { name: 'chromium', use: chromium },
  { name: 'firefox', use: devices['Desktop Firefox'], grep: /@cross-browser/ },
  { name: 'webkit', use: devices['Desktop Safari'], grep: /@cross-browser/ },
];

export default defineConfig({
  testDir: '.',
  testMatch: /specs\/.*\.spec\.ts$/,
  fullyParallel: true,
  forbidOnly: ci,
  // One retry on CI, reported as flaky in the HTML report: a flaky pass is visible, never silent.
  retries: ci ? 1 : 0,
  // A loaded runner also hosts the stack (Mongo, Keycloak, app, nginx); two workers do not starve it (old system).
  workers: Number(process.env['E2E_WORKERS'] ?? 2),
  timeout: 60_000,
  expect: { timeout: ci ? 15_000 : 10_000 },
  reporter: blob
    ? [['list'], ['blob', { outputDir: 'blob-report', fileName: `${blob}.zip` }]]
    : [
        ['list'],
        ['html', { open: 'never', outputFolder: 'playwright-report' }],
        ['junit', { outputFile: 'test-results/junit.xml' }],
        ['json', { outputFile: 'test-results/results.json' }],
      ],
  use: {
    baseURL: stack ?? `http://127.0.0.1:${RELEASE_PORT}`,
    // The compose stack has a self-signed certificate.
    ignoreHTTPSErrors: !!stack,
    locale: 'cs-CZ',
    timezoneId: 'Europe/Prague',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    ...browsers.flatMap(({ name, use, grep }) => [
      // In the job's own engine (DEVCR-V5 M1): a Firefox or WebKit job installs only that engine.
      // Its teardown (#463) runs once every project that used the warm-up is done: the seeded chapter must be unchanged.
      ...(stack
        ? [
            {
              name: `warm-up-${name}`,
              testDir: '.',
              testMatch: /setup\/warm-up\.setup\.ts$/,
              use,
              teardown: `seed-guard-${name}`,
            },
            { name: `seed-guard-${name}`, testDir: '.', testMatch: /setup\/seed-guard\.teardown\.ts$/, use },
          ]
        : []),
      {
        name,
        use,
        grep,
        grepInvert: notOnLocalServer,
        // perf and the authorization sweep run only in their own projects (below).
        testIgnore: [/specs\/perf\.spec\.ts$/, /specs\/authz-sweep\.spec\.ts$/],
        dependencies: stack ? [`warm-up-${name}`] : [],
      },
      {
        name: `${name}-bdd`,
        testDir: bddDir,
        testMatch: /\.spec\.js$/,
        use,
        // The M2 exit path runs only in its own project (below): it needs the staging seed data.
        grepInvert: [/@exit/, ...(notOnLocalServer ? [notOnLocalServer] : [])],
        dependencies: stack ? [`warm-up-${name}`] : [],
      },
    ]),
    {
      // M2, M3, v1.1, analytics and "Po v1" exit (docs/history/m2-exit.md, m3-exit.md, v11-exit.md, an-exit.md,
      // pv1-exit.md): features/exit-m2.feature, exit-m3.feature, exit-v11.feature, exit-an.feature and exit-pv1.feature
      // on the staging-like stack with the seed of scripts/seed (exit-an and exit-pv1 also need the k6 students and read
      // the stack's Mongo), selected explicitly (`--project=exit`, add `--grep @exit-v11` for one of them), never part
      // of the usual run. One worker (PV-15): exit-pv1's Moodle import shared the gateway's `upload` zone with the model
      // uploads of its other scenarios and got 429 in parallel; since #356 it has its own zone `import`.
      name: 'exit',
      testDir: bddDir,
      testMatch: /\.spec\.js$/,
      use: chromium,
      grep: /@exit/,
      grepInvert: notOnLocalServer,
      workers: 1,
      dependencies: stack ? ['warm-up-chromium'] : [],
    },
    // The "Po v1" exit in the other two engines (PV-15, pv1-exit.md): `E2E_EXIT_ENGINES=1 … --project=exit-firefox
    // --grep @exit-pv1` (and webkit). Only exit-pv1 was written for them (its one axe step, the 2D heatmap section,
    // runs in all three); the older exits ran in Chromium only. One worker each, and only when asked for: otherwise an
    // unfiltered run would start exit-pv1 in three projects at once against the same `upload` zone.
    ...(process.env['E2E_EXIT_ENGINES'] ? (['firefox', 'webkit'] as const) : []).map((name) => ({
      name: `exit-${name}`,
      testDir: bddDir,
      testMatch: /\.spec\.js$/,
      use: browsers.find((b) => b.name === name)!.use,
      grep: /@exit-pv1/,
      grepInvert: notOnLocalServer,
      workers: 1,
      dependencies: stack ? [`warm-up-${name}`] : [],
    })),
    {
      // The authorization sweep (#365, specs/authz-sweep.spec.ts, lib/authz-sweep): every operation × identity × object
      // class against the matrix, ≤ 10 requests a second, ~3000 cells in about 7.5 minutes with fixture and warm-up
      // (measured 15. 12. 2026). Meant to be selected (`--project=authz`); CI's suite jobs name their projects
      // (`--project=chromium …`), but any run without `--project` against a stack (BASE_URL), `pnpm e2e` included,
      // runs it, as it runs `exit`. It needs the synthetic students of perf/k6/create-users.sh and the stack's Docker
      // (seed:pv1). CI runs it in its own job `E2E (authz)` with the other engines (full-ci, nightly, by hand;
      // .github/workflows/e2e.yml). One worker: the sweep keeps its own rate.
      name: 'authz',
      testMatch: /specs\/authz-sweep\.spec\.ts$/,
      use: chromium,
      grepInvert: notOnLocalServer,
      workers: 1,
      dependencies: stack ? ['warm-up-chromium'] : [],
    },
    // perf in two halves of about the same length (#336, lib/perf-split.ts; on CI one job and one stack each,
    // `E2E (perf 1/2)` and `2/2`): perf-a takes the tests whose titles match PERF_A, perf-b every other perf test, so
    // together they are exactly specs/perf.spec.ts and a new perf test lands in perf-b. Run together (`--project=perf`,
    // `pnpm e2e`), perf-b waits for perf-a, so one perf test measures at a time; as with the serial project before, a
    // failure in perf-a skips the rest. `perf` has no tests of its own and runs both halves. Thresholds and p75 live
    // in the spec and lib/vitals.ts, not here.
    ...(['perf-a', 'perf-b'] as const).map((name) => ({
      name,
      use: chromium,
      testMatch: /specs\/perf\.spec\.ts$/,
      ...(name === 'perf-a' ? { grep: PERF_A } : {}),
      grepInvert: [...(name === 'perf-b' ? [PERF_A] : []), ...(notOnLocalServer ? [notOnLocalServer] : [])],
      dependencies:
        name === 'perf-b' && !perfHalf ? ['perf-a'] : perfAlone ? (stack ? ['warm-up-chromium'] : []) : ['chromium'],
    })),
    {
      name: 'perf',
      testMatch: /^$/,
      dependencies: ['perf-a', 'perf-b'],
    },
  ],
  webServer: stack
    ? undefined
    : {
        // RELEASE_DIR is relative to the repository root, as in lib/release.ts.
        command: `node ../tools/mf-config/src/serve.ts ${RELEASE_PORT} ${path.resolve(import.meta.dirname, '..', process.env['RELEASE_DIR'] ?? 'release/current')}`,
        url: `http://127.0.0.1:${RELEASE_PORT}/`,
        reuseExistingServer: !ci,
      },
});
