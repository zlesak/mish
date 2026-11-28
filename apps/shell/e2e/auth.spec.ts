// Sign-in against the compose stack (W2: nginx + Keycloak realm `mish`), W10 Done: alice (teacher) and bart (student),
// a teacher-only route is a 403 page for a student, tokens never in Web Storage, the session survives a reload
// (hidden-frame restore) and only the callback page may be framed. Needs BASE_URL=https://localhost:9443 and the
// release deployed into the stack (docs/runbooks/local-stack.md); skipped against the local release server.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { texts } from './release';

test.skip(!process.env['BASE_URL'], 'needs the compose stack (BASE_URL) with Keycloak');

/** Seed users of the local realm (infra/keycloak/realm-mish.json, test values only). */
const realm = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../../infra/keycloak/realm-mish.json'), 'utf8'),
) as { users: { username: string; credentials: { value: string }[] }[] };
const passwordOf = (username: string) => realm.users.find((u) => u.username === username)!.credentials[0]!.value;

const h1 = (page: Page) => page.getByRole('heading', { level: 1 });

/** Records the tokens Keycloak hands out (token endpoint responses), to look for them in Web Storage. */
function recordTokens(page: Page): string[] {
  const tokens: string[] = [];
  page.on('response', async (response) => {
    if (!response.url().endsWith('/protocol/openid-connect/token') || !response.ok()) return;
    const body = (await response.json()) as Record<string, unknown>;
    for (const key of ['access_token', 'refresh_token', 'id_token'])
      if (typeof body[key] === 'string') tokens.push(body[key]);
  });
  return tokens;
}

async function keycloakLogin(page: Page, username: string) {
  await page.waitForURL(/\/auth\/realms\/mish\/protocol\/openid-connect\/auth/);
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(passwordOf(username));
  await page.locator('#kc-login').click();
}

async function storage(page: Page): Promise<string> {
  return page.evaluate(() =>
    [localStorage, sessionStorage].flatMap((s) => Object.keys(s).map((k) => `${k}=${s.getItem(k) ?? ''}`)).join('\n'),
  );
}

test('headers: pages keep frame-ancestors none; only the sign-in callback page may be framed by the app', async ({
  request,
}) => {
  const page = await request.get('/');
  expect(page.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(page.headers()['x-frame-options']).toBe('DENY');
  for (const file of ['/auth-callback.html', '/auth-callback.js']) {
    const callback = await request.get(file);
    expect(callback.status()).toBe(200);
    expect(callback.headers()['content-security-policy']).toContain("frame-ancestors 'self'");
    expect(callback.headers()['x-frame-options']).toBe('SAMEORIGIN');
  }
  const other = await request.get('/models');
  expect(other.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
});

test('bart (student): signs in from the menu, back on the page; the teacher route is the 403 page', async ({
  page,
}) => {
  const tokens = recordTokens(page);
  await page.goto('/chapters');
  await expect(h1(page)).toHaveText(texts.chapters.page.title);
  await page.getByRole('button', { name: texts.shell.account.menu }).click();
  await page.getByRole('menuitem', { name: texts.shell.account.signIn }).click();
  await keycloakLogin(page, 'bart');
  await expect(page).toHaveURL(/\/chapters$/);
  await expect(page.getByRole('button', { name: /bart/i })).toBeVisible();
  expect(page.url()).not.toMatch(/code=|state=/);

  await page.goto('/models/novy');
  await expect(h1(page)).toHaveText(texts.shell.forbidden.title);
  await expect(page.getByText(texts.errors.ROLE_REQUIRED)).toBeVisible();
  await expect(page.getByText(texts.models.create.pending)).toHaveCount(0);

  expect(tokens.length).toBeGreaterThanOrEqual(2);
  const stored = await storage(page);
  for (const token of tokens) expect(stored).not.toContain(token);
});

test('alice (teacher): the teacher route sends her to Keycloak and back; a reload keeps her signed in', async ({
  page,
}) => {
  const tokens = recordTokens(page);
  await page.goto('/models/novy');
  await keycloakLogin(page, 'alice');
  await expect(page).toHaveURL(/\/models\/novy$/);
  await expect(h1(page)).toHaveText(texts.models.create.title);

  // Reload: no token survives in the page, the hidden frame restores the session from Keycloak's SSO cookie.
  await page.reload();
  await expect(h1(page)).toHaveText(texts.models.create.title);
  await expect(page.locator('#username')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);

  const stored = await storage(page);
  expect(tokens.length).toBeGreaterThanOrEqual(2);
  for (const token of tokens) expect(stored).not.toContain(token);

  // Sign-out ends the Keycloak session: the teacher route asks for the password again.
  await page.getByRole('button', { name: /alice/i }).click();
  const logout = page.waitForRequest(/\/protocol\/openid-connect\/logout\?/);
  await page.getByRole('menuitem', { name: texts.shell.account.signOut }).click();
  expect((await logout).url()).toContain('id_token_hint=');
  await expect.poll(() => new URL(page.url()).pathname).toBe('/');
  await expect(page.getByRole('button', { name: texts.shell.account.menu })).toBeVisible();
  await page.goto('/models/novy');
  await expect(page.locator('#username')).toBeVisible();
});

test('an anonymous visitor: restore finds no session, the page stays public, no error', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(h1(page)).toHaveText(texts.shell.home.title);
  await expect(page.getByRole('button', { name: texts.shell.account.menu })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
  expect(errors).toEqual([]);
});
