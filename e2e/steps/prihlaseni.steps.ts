// Steps of features/prihlaseni.feature. Texts are referenced as "<namespace>:<key>" of the cs catalogs, so a feature
// reads like the screen and a reworded text changes one catalog, not the feature.
import { expect, type Page } from '@playwright/test';
import { createBdd, test as base } from 'playwright-bdd';

import { expectSignInError, KEYCLOAK_LOGIN, signIn, type TestUser } from '../lib/keycloak';
import { settle } from '../lib/routes';
import { expectSignedIn, useSession } from '../lib/session';
import { catalogText, texts } from '../lib/texts';

const test = base.extend<{ tokens: string[]; pageErrors: string[] }>({
  /** Tokens Keycloak hands out to this page (token endpoint responses), to look for them in Web Storage. */
  tokens: [
    async ({ page }, use) => {
      const tokens: string[] = [];
      page.on('response', async (response) => {
        if (!response.url().endsWith('/protocol/openid-connect/token') || !response.ok()) return;
        const body = (await response.json()) as Record<string, unknown>;
        for (const key of ['access_token', 'refresh_token', 'id_token'])
          if (typeof body[key] === 'string') tokens.push(body[key]);
      });
      await use(tokens);
    },
    { auto: true },
  ],
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await use(errors);
    },
    { auto: true },
  ],
});
export { test };

const { Given, When, Then } = createBdd(test);
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });

Given('nepřihlášený návštěvník otevře stránku {string}', async ({ page }, path: string) => {
  await page.goto(path);
  // A teacher-only page goes on to Keycloak; any other page first finishes the session restore (hidden frame), which
  // re-renders the account menu: clicking it earlier can hit the old button (seen in Firefox).
  await page.waitForLoadState('networkidle');
  if (!KEYCLOAK_LOGIN.test(new URL(page.url()).pathname)) await settle(page);
});

Given('je přihlášený uživatel {string}', async ({ context }, user: TestUser) => {
  await useSession(context, user);
});

// Also matches "Když otevře …" and "A otevře …": step texts are keyword-agnostic.
Given('otevře stránku {string}', async ({ page }, path: string) => {
  await page.goto(path);
});

/** Opens the account menu once the button is there and waits for the open menu before its item is clicked. */
async function chooseFromAccountMenu(page: Page, button: string | RegExp, item: string): Promise<void> {
  await page.getByRole('button', { name: button }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.getByRole('menuitem', { name: item }).click();
}

When('se přihlásí z menu účtu jako {string}', async ({ page }, user: TestUser) => {
  // #246: a visitor has the "Přihlásit" link in the header, not the menu.
  await page.getByRole('banner').getByRole('link', { name: texts.shell.account.signIn }).click();
  await signIn(page, user);
  await expectSignedIn(page, user);
});

/** Sign-in on the Keycloak form the page was sent to; done once the app shows the user's account menu (m3). */
const signInOnForm = async ({ page }: { page: Page }, user: TestUser) => {
  await signIn(page, user);
  await expectSignedIn(page, user);
};
When('se na přihlašovacím formuláři přihlásí jako {string}', signInOnForm);
When('přihlásí se na přihlašovacím formuláři jako {string}', signInOnForm);

When('se na přihlašovacím formuláři přihlásí neexistující uživatel', async ({ page }) => {
  // A user name no realm has and a low-entropy fake password: nothing real, and Keycloak's brute-force protection
  // cannot lock alice or bart for the scenarios running next to this one (DEVCR-V5 m2). Keycloak answers an unknown
  // user exactly like a wrong password.
  await expect(signIn(page, 'nikdo-takovy', 'chybne-heslo')).rejects.toThrow(/Keycloak rejected nikdo-takovy/);
});

When('obnoví stránku', async ({ page }) => {
  await page.reload();
});

When('se odhlásí z menu účtu', async ({ page }) => {
  const logout = page.waitForRequest(/\/protocol\/openid-connect\/logout\?/);
  await chooseFromAccountMenu(page, /alice|bart/i, texts.shell.account.signOut);
  expect((await logout).url()).toContain('id_token_hint=');
});

// NAV-006: answers waiting in the browser would be lost, so the app asks first.
When('se odhlásí z menu účtu a potvrdí ztrátu neodeslaných odpovědí', async ({ page }) => {
  const logout = page.waitForRequest(/\/protocol\/openid-connect\/logout\?/);
  await chooseFromAccountMenu(page, /alice|bart/i, texts.shell.account.signOut);
  const question = page.getByRole('alertdialog', { name: texts.shell.account.signOutAsk.title });
  await expect(question).toContainText(texts.shell.account.signOutAsk.unsent);
  await question.getByRole('button', { name: texts.shell.account.signOut }).click();
  await logout;
});

Then('je zpět na stránce {string} s nadpisem {string}', async ({ page }, path: string, title: string) => {
  await expect.poll(() => new URL(page.url()).pathname).toBe(path);
  await expect(h1(page)).toHaveText(catalogText(title));
});

Then('menu účtu patří uživateli {string}', async ({ page }, user: string) => {
  await expect(page.getByRole('button', { name: new RegExp(user, 'i') })).toBeVisible();
});

Then('v adrese nezůstal autorizační kód', async ({ page }) => {
  expect(page.url()).not.toMatch(/code=|state=/);
});

Then('žádný token z Keycloaku není ve Web Storage', async ({ page, tokens }) => {
  expect(tokens.length).toBeGreaterThanOrEqual(2);
  const stored = await page.evaluate(() =>
    [localStorage, sessionStorage].flatMap((s) => Object.keys(s).map((k) => `${k}=${s.getItem(k) ?? ''}`)).join('\n'),
  );
  for (const token of tokens) expect(stored).not.toContain(token);
});

Then('vidí stránku {string} s důvodem {string}', async ({ page }, title: string, reason: string) => {
  await expect(h1(page)).toHaveText(catalogText(title));
  await expect(page.getByText(catalogText(reason))).toBeVisible();
});

Then('nevidí text {string}', async ({ page }, text: string) => {
  await expect(page.getByText(catalogText(text))).toHaveCount(0);
});

Then('vidí nadpis {string} bez nového přihlášení', async ({ page }, title: string) => {
  // No token survives in the page: the hidden frame restores the session from Keycloak's SSO cookie, then goes away.
  await expect(h1(page)).toHaveText(catalogText(title));
  await expect(page.locator('#username')).toHaveCount(0);
  await expect(page.locator('iframe')).toHaveCount(0);
});

Then('je na úvodní stránce jako nepřihlášený návštěvník', async ({ page }) => {
  await expect.poll(() => new URL(page.url()).pathname).toBe('/');
  await expect(page.getByRole('banner').getByRole('link', { name: texts.shell.account.signIn })).toBeVisible();
});

Then('stránka učitele {string} znovu chce heslo', async ({ page }, path: string) => {
  await page.goto(path);
  await expect(page.locator('#username')).toBeVisible();
});

Then('přihlašovací formulář hlásí chybné jméno nebo heslo', async ({ page }) => {
  await expectSignInError(page);
});

Then('menu účtu nabízí přihlášení', async ({ page }) => {
  await expect(page.getByRole('banner').getByRole('link', { name: texts.shell.account.signIn })).toBeVisible();
});

Then('stránka nehlásí žádnou chybu', async ({ page, pageErrors }) => {
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(pageErrors).toEqual([]);
});
