// MF e2e on the assembled release (MF-01, MF-05, MF-06, #39): build it first with `pnpm build:release` at the root.
// Full Chromium, not the headless shell (same as the @mish/ui runs; WebGL for the 3D routes).
import { defineConfig } from '@playwright/test';

export const RELEASE_PORT = 6010;
/** BASE_URL: run against a release already served elsewhere (e.g. nginx of infra/compose.yaml), no local server. */
const external = process.env['BASE_URL'];

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: external ?? `http://127.0.0.1:${RELEASE_PORT}`,
    // The local stack uses a self-signed certificate.
    ignoreHTTPSErrors: !!external,
    browserName: 'chromium',
    channel: 'chromium',
    locale: 'cs-CZ',
    timezoneId: 'Europe/Prague',
  },
  webServer: external
    ? undefined
    : {
        command: `node ../../tools/mf-config/src/serve.ts ${RELEASE_PORT} ${process.env['RELEASE_DIR'] ?? '../../release/current'}`,
        url: `http://127.0.0.1:${RELEASE_PORT}/`,
        reuseExistingServer: !process.env['CI'],
      },
});
