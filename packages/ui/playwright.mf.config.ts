// MF-01 / #19 e2e on the built MF fixture (mf-fixture/: a host and a remote configured through @mish/mf-config like
// apps/shell and apps/models). Build it first: pnpm --filter @mish/ui build-mf-fixture.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'mf-fixture',
  testMatch: '*.spec.ts',
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:6008', browserName: 'chromium', channel: 'chromium' },
  webServer: {
    command: 'node visual/serve.mjs 6008 mf-fixture',
    url: 'http://127.0.0.1:6008/index.html',
    reuseExistingServer: !process.env['CI'],
  },
});
