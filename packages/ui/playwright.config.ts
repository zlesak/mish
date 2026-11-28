// TS-07: visual regression of every story in the light and the dark mode (Playwright `toHaveScreenshot`, no external
// service). Baselines are rendered in the official Playwright image (fonts and anti-aliasing differ per OS), so run
// them through `pnpm --filter @mish/ui test-visual:docker`; CI runs the same image (.github/workflows/storybook.yml).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'visual',
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}{ext}',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://127.0.0.1:6007',
    browserName: 'chromium',
    // Full Chromium, not the headless shell (same renderer as the test-runner).
    channel: 'chromium',
    viewport: { width: 1024, height: 768 },
    deviceScaleFactor: 1,
    locale: 'cs-CZ',
    timezoneId: 'Europe/Prague',
  },
  expect: {
    // Exact: any changed pixel fails, so even a slightly changed colour token is caught (a 0.02 threshold let
    // navy #003657 → #003a5c pass). Rendering is deterministic inside the pinned image.
    toHaveScreenshot: { threshold: 0, maxDiffPixels: 0, animations: 'disabled', caret: 'hide' },
  },
  webServer: {
    command: 'node visual/serve.mjs 6007',
    url: 'http://127.0.0.1:6007/index.json',
    reuseExistingServer: !process.env['CI'],
  },
});
