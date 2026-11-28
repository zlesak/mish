import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  workers: 1, // measurements must not compete for CPU/network
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:4310',
    // Full Chromium, not the headless shell: the headless shell has no WebGL on the reference Mac.
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
  },
  webServer: {
    command: 'node scripts/serve.mjs',
    url: 'http://localhost:4310/',
    reuseExistingServer: false,
  },
});
