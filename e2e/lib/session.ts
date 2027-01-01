// Sessions of the test users for the whole run: the warm-up project signs each one in once and keeps the browser state
// (Keycloak's SSO cookies; the app keeps tokens in memory only, R16). A test that needs a signed-in user adds those
// cookies and opens the app, which restores the session through its hidden frame like after a reload.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { putDataNoticeAway } from './data-notice';
import { signIn, type TestUser } from './keycloak';
import { settle } from './routes';

/** One session per user and browser engine: each engine's jobs run its own warm-up (CI installs one engine per job). */
export const stateFile = (user: TestUser, engine: string) =>
  path.resolve(import.meta.dirname, `../.auth/${engine}-${user}.json`);

/**
 * Starts the shell's sign-in from `returnTo` and signs `user` in on the Keycloak form; ends back on `returnTo`. Signing
 * in from the landing page (`/`) ends on the overview `/dashboard` (R54, #63), not back on the landing page.
 */
export async function signInFromShell(page: Page, user: TestUser, returnTo = '/'): Promise<void> {
  await page.goto(`/sign-in?return=${encodeURIComponent(returnTo)}`);
  await signIn(page, user);
  await expect.poll(() => new URL(page.url()).pathname).toBe(returnTo === '/' ? '/dashboard' : returnTo);
  await expectSignedIn(page, user);
}

/**
 * The page has finished restoring the session and shows `user`'s account menu. The shell re-renders the account
 * button when the restore ends; clicking it earlier can hit the old element (DEVCR-V5 m3, WebKit).
 */
export async function expectSignedIn(page: Page, user: TestUser): Promise<void> {
  await settle(page);
  // On a phone the header has the menu button instead (#655); whose account it is, the opened sheet says.
  const account = page.getByRole('button', { name: new RegExp(user, 'i') }).or(phoneMenuButton(page));
  await expect(account.filter({ visible: true })).toBeVisible();
}

/** The one button of a narrow header (#655), in place of the navigation and the account. */
export const phoneMenuButton = (page: Page): Locator => page.getByRole('banner').locator('button[data-tour="nav"]');

/**
 * Opens the account menu of the header at any width and returns it: the menu under the account button, on a phone the
 * sheet (#655). `account` is what names the signed-in user (the button's name; in the sheet its title).
 */
export async function openAccountMenu(page: Page, account: string | RegExp): Promise<Locator> {
  const phone = phoneMenuButton(page);
  const wide = page.getByRole('button', { name: account });
  await expect(wide.or(phone).filter({ visible: true })).toBeVisible();
  if (await phone.isVisible()) {
    await phone.click();
    const sheet = page.getByRole('dialog', { name: account });
    await expect(sheet).toBeVisible();
    return sheet;
  }
  await wide.click();
  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  return menu;
}

/** An item of the opened account menu: a menu item, on a phone a link or a button of the sheet. */
export const accountItem = (menu: Locator, name: string): Locator =>
  menu
    .getByRole('menuitem', { name })
    .or(menu.getByRole('link', { name }))
    .or(menu.getByRole('button', { name, exact: true }));

/**
 * Adds the warm-up session of `user` to the context (call before the first page of the test). `dataNotice` leaves the
 * notice of the first sign-in on the overview (data-notice.ts).
 */
export async function useSession(
  context: BrowserContext,
  user: TestUser,
  { dataNotice = false }: { dataNotice?: boolean } = {},
): Promise<void> {
  if (!dataNotice) await putDataNoticeAway(context);
  const file = stateFile(user, context.browser()!.browserType().name());
  if (!existsSync(file)) throw new Error(`no warm-up session for ${user} (${file}); run the warm-up project first`);
  const { cookies } = JSON.parse(readFileSync(file, 'utf8')) as {
    cookies: Parameters<BrowserContext['addCookies']>[0];
  };
  await context.addCookies(cookies);
}
