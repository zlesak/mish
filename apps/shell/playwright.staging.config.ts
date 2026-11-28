// M1 exit against a deployed release stack (W11): STAGING_URL=https://localhost:9543 pnpm test:e2e:staging.
// Nothing is served locally: the stack is infra/compose.yaml + infra/compose.staging.yaml, deployed by
// infra/deploy/deploy.sh (docs/runbooks/deploy.md). Full Chromium, as the other e2e runs.
import { defineConfig } from '@playwright/test';

const baseURL = process.env['STAGING_URL'];
if (!baseURL) throw new Error('STAGING_URL is required (e.g. https://localhost:9543)');

export default defineConfig({
  testDir: 'e2e-staging',
  forbidOnly: !!process.env['CI'],
  reporter: 'list',
  use: {
    baseURL,
    // The local staging-like stack has a self-signed certificate (a real one comes with the VM, M4).
    ignoreHTTPSErrors: true,
    browserName: 'chromium',
    channel: 'chromium',
    locale: 'cs-CZ',
    timezoneId: 'Europe/Prague',
  },
});
