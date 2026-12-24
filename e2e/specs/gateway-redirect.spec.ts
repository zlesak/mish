// The gateway's own redirects (zlesak/mish#723): nginx listens on 8443 inside its container and is published on another
// port, so a redirect it makes itself (`/docs`, a folder of the release, to `/docs/`) must be relative.
import { expect, test } from '@playwright/test';

test(
  '#723: GET /docs redirects without naming the inner port of the gateway',
  { tag: ['@platform', '@stack'] },
  async ({ request }) => {
    const response = await request.get('/docs', { maxRedirects: 0 });
    expect(response.status()).toBe(301);
    expect(response.headers()['location']).toBe('/docs/');
  },
);
