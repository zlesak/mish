// The identity-admin block of the gateway (zlesak/mish#369, #375), checked through the real nginx: the admin console
// and REST API of Keycloak (`/auth/admin…`) and the `master` realm get nginx's own 404, in several spellings nginx
// normalises onto them, while the app realm's discovery and keys still pass through. The regexes of the template are
// checked by tools/ci/tests/gateway-auth-admin.test.ts, more spellings by infra/scripts/smoke.sh; this spec runs on
// every PR that runs the e2e suite (all but docs-only ones).
// The signal is the one of smoke.sh: nginx's own error page ends with `<center>nginx</center>`, a 404 of Keycloak is
// JSON (`/auth/administrator` below is one). No sign-in, a dozen GETs at most 10 a second.
import { expect, test, type APIRequestContext, type APIResponse } from '@playwright/test';
import { RateLimiter } from '../lib/authz-sweep/client';

/** Answered by nginx itself (`location ~* "^/auth/admin(?:[/;]|$)"` and `^/auth/realms/master(?:[/;]|$)`). */
const BLOCKED = [
  '/auth/admin',
  '/auth/admin/',
  '/auth/admin;x',
  '/auth/ADMIN',
  '/auth/admin/master/console/',
  '/auth/realms/master',
  '/auth/realms/master/protocol/openid-connect/certs',
  // merge_slashes: nginx matches the merged `/auth/admin`.
  '//auth//admin',
  // Percent-encoded: Playwright sends them unchanged, nginx decodes before matching.
  '/auth/%61dmin',
  '/auth%2Fadmin',
  '/auth/admin%3Bx/master/console/',
  // `./` and `..` spellings stay in smoke.sh (curl --path-as-is): Playwright resolves them before sending.
] as const;

/** nginx's own error page; Keycloak never answers with it (its 404 is JSON). */
const NGINX_PAGE = '<center>nginx</center>';

async function expectGateway404(response: APIResponse, path: string) {
  expect(response.status(), path).toBe(404);
  expect(await response.text(), path).toContain(NGINX_PAGE);
}

test(
  '#369: Keycloak admin and the master realm get the gateway’s own 404; the app realm still answers',
  { tag: ['@platform', '@stack'] },
  async ({ request, baseURL }) => {
    const limiter = new RateLimiter(10);
    const get = async (context: APIRequestContext, path: string) => {
      await limiter.slot();
      // Absolute: a relative `//auth…` would be read as a host.
      return context.get(`${baseURL}${path}`, { maxRedirects: 0 });
    };

    for (const path of BLOCKED) await expectGateway404(await get(request, path), path);

    // Controls: the app realm (the SPA signs in against it) and a path the block does not cover.
    for (const path of [
      '/auth/realms/mish/.well-known/openid-configuration',
      '/auth/realms/mish/protocol/openid-connect/certs',
    ]) {
      const ok = await get(request, path);
      expect(ok.status(), path).toBe(200);
      expect(ok.headers()['content-type'], path).toMatch(/^application\/json/);
    }
    // Reaches Keycloak (its own 404 JSON): the block is not a prefix match on `/auth/admin`.
    const other = await get(request, '/auth/administrator');
    expect(other.status()).toBe(404);
    expect(other.headers()['content-type']).toMatch(/^application\/json/);
    expect(await other.text()).not.toContain(NGINX_PAGE);
  },
);
