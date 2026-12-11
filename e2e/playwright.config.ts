// The one e2e suite of MISH v1 (#15, W14). Two targets, the same tests:
//   BASE_URL=https://localhost:9543 pnpm e2e   the compose stack with a deployed release (CI: .github/workflows/e2e.yml,
//                                              locally: e2e/scripts/stack.sh, docs/runbooks/e2e.md); everything runs
//   pnpm e2e                                   the release in release/current served by a local static server with the
//                                              production CSP (no Keycloak, no API): tests tagged @stack are skipped
// Projects: `warm-up-<browser>` signs alice and bart in once (in that browser) before anything else (old system #60: the first Keycloak login after
// start is slow or discarded); `chromium` runs every spec, `firefox` and `webkit` the specs tagged @cross-browser (shell
// navigation, MF-06, the 3D scene: what differs between engines); `<browser>-bdd` runs the Czech features (sign-in and
// roles) in every browser; `perf` runs alone after
// `chromium` (LCP/CLS on a quiet machine; Chromium only, network emulation and LCP need the DevTools protocol).
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';
import { defineBddConfig } from 'playwright-bdd';

export const RELEASE_PORT = 6010;
/** The compose stack's browser-facing URL; unset = local release server. */
const stack = process.env['BASE_URL'];
const ci = !!process.env['CI'];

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
  reporter: [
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
      ...(stack ? [{ name: `warm-up-${name}`, testDir: '.', testMatch: /setup\/warm-up\.setup\.ts$/, use }] : []),
      {
        name,
        use,
        grep,
        grepInvert: notOnLocalServer,
        testIgnore: /specs\/perf\.spec\.ts$/,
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
      // M2, M3, v1.1 and analytics exit (docs/runbooks/m2-exit.md, m3-exit.md, v11-exit.md, an-exit.md):
      // features/exit-m2.feature, exit-m3.feature, exit-v11.feature and exit-an.feature on the staging-like stack with
      // the seed of scripts/seed (exit-an also needs the k6 students and reads the stack's Mongo), selected explicitly
      // (`--project=exit`, add `--grep @exit-v11` for one of them), never part of the usual run.
      name: 'exit',
      testDir: bddDir,
      testMatch: /\.spec\.js$/,
      use: chromium,
      grep: /@exit/,
      grepInvert: notOnLocalServer,
      dependencies: stack ? ['warm-up-chromium'] : [],
    },
    {
      name: 'perf',
      use: chromium,
      testMatch: /specs\/perf\.spec\.ts$/,
      grepInvert: notOnLocalServer,
      dependencies: ['chromium'],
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
