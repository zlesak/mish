// `playwright merge-reports --config merge.config.ts blob-reports/` (CI, job `E2E (chromium)`, #336): the blob reports
// of the chromium shards become the one report a run always had, at the same paths (playwright.config.ts reporter).
// testDir as in playwright.config.ts, so the merged report names the files as an unsharded run does.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
    ['junit', { outputFile: 'test-results/junit.xml' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
});
