// M1 exit (W11, PLAN §6; was apps/shell/e2e-staging): the release deployed by infra/deploy/deploy.sh serves the shell
// with both remotes, and the stack's Keycloak signs in alice (teacher) and bart (student) for the SPA client with the
// authorization code + PKCE flow, the token carries the roles and the app accepts it. The same sign-in through the
// shell's UI is features/prihlaseni.feature.
import { createHash, randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { remoteList, remotes } from '../../apps/shell/src/remotes';
import { passwordOf } from '../lib/keycloak';
import shellCs from '../../packages/i18n/locales/cs/shell.json' with { type: 'json' };
import modelsCs from '../../packages/i18n/locales/cs/models.json' with { type: 'json' };
import chaptersCs from '../../packages/i18n/locales/cs/chapters.json' with { type: 'json' };
import quizzesCs from '../../packages/i18n/locales/cs/quizzes.json' with { type: 'json' };

const titles = { models: modelsCs.page.title, chapters: chaptersCs.page.title, quizzes: quizzesCs.page.title };
const base64url = (b: Buffer) => b.toString('base64url');

/** Collects failed responses and console errors of a page, so a broken remote cannot pass unnoticed. */
function watch(page: Page) {
  const failures: string[] = [];
  page.on('response', (r) => {
    if (r.status() >= 400) failures.push(`${r.status()} ${new URL(r.url()).pathname}`);
  });
  page.on('pageerror', (e) => failures.push(`pageerror ${e.message}`));
  return failures;
}

test(
  'the release serves the shell and loads every remote from the same release',
  { tag: ['@platform', '@stack'] },
  async ({ page, request }) => {
    const release = await (await request.get('/release.json')).json();
    expect([...release.remotes].sort()).toEqual([...remoteList].sort());
    expect(release.commit).toMatch(/^[0-9a-f]{40}$/);
    const health = await (await request.get('/api/health')).json();
    expect(health).toEqual({ status: 'UP', version: release.commit });
    // The empty module of M1 (apps/api/src/modules/ping), deployed in the same app image.
    expect(await (await request.get('/api/ping')).json()).toEqual({ pong: true });

    const failures = watch(page);
    await page.goto('/');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(shellCs.home.title);
    for (const name of remoteList) {
      const entry = page.waitForResponse((r) => r.url().endsWith(`/remotes/${name}/remoteEntry.js`));
      await page.goto(remotes[name].basePath);
      expect((await entry).status()).toBe(200);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(titles[name]);
      await expect(page.getByRole('alert')).toHaveCount(0);
    }
    expect(failures).toEqual([]);
  },
);

for (const { user, has, hasNot } of [
  { user: 'alice' as const, has: ['teacher', 'student'], hasNot: [] as string[] },
  { user: 'bart' as const, has: ['student'], hasNot: ['teacher'] },
]) {
  test(
    `${user} signs in through the staging Keycloak (mish-spa, code + PKCE) and lands on the shell`,
    { tag: ['@platform', '@stack'] },
    async ({ page, request, baseURL }) => {
      const redirectUri = `${baseURL}/`;
      const verifier = base64url(randomBytes(32));
      const challenge = base64url(createHash('sha256').update(verifier).digest());
      const state = base64url(randomBytes(16));
      const realm = `${baseURL}/auth/realms/mish/protocol/openid-connect`;
      const params = new URLSearchParams({
        client_id: 'mish-spa',
        response_type: 'code',
        scope: 'openid',
        redirect_uri: redirectUri,
        state,
        code_challenge: challenge,
        code_challenge_method: 'S256',
      });
      await page.goto(`${realm}/auth?${params}`);
      await page.locator('#username').fill(user);
      await page.locator('#password').fill(passwordOf(user));
      await page.locator('#kc-login').click();

      await page.waitForURL((url) => url.origin === new URL(baseURL!).origin && url.searchParams.has('code'));
      const back = new URL(page.url());
      expect(back.searchParams.get('state')).toBe(state);
      // The redirect target is the deployed shell.
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(shellCs.home.title);

      const token = await request.post(`${realm}/token`, {
        form: {
          grant_type: 'authorization_code',
          client_id: 'mish-spa',
          code: back.searchParams.get('code')!,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
      });
      expect(token.status()).toBe(200);
      const { access_token: accessToken } = await token.json();
      const claims = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString());
      expect(claims.iss).toBe(`${baseURL}/auth/realms/mish`);
      expect(claims.preferred_username).toBe(user);
      for (const role of has) expect(claims.realm_access.roles).toContain(role);
      for (const role of hasNot) expect(claims.realm_access.roles).not.toContain(role);

      // The app accepts the staging token (DEVCR-V4 N3): the issuer is the browser-facing URL, the keys come from
      // Keycloak inside the network (OIDC_ISSUER vs OIDC_JWKS_URI, compose.staging.yaml). listOperations = own only.
      const own = await request.get('/api/operations', { headers: { Authorization: `Bearer ${accessToken}` } });
      expect(own.status()).toBe(200);
      expect((await request.get('/api/operations')).status()).toBe(401);
    },
  );
}
