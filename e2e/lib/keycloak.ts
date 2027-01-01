// Sign-in on the Keycloak form of the compose stack (realm `mish`, infra/keycloak/realm-mish.json). Test users only:
// alice and dana (teachers), bart and erik (students; erik in no group, V11-7) and carol (administrator) of the local
// test realm; passwords are read from the realm export, never typed in.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { putDataNoticeAway } from './data-notice';

export type TestUser = 'alice' | 'bart' | 'carol' | 'dana' | 'erik';

const realm = JSON.parse(
  readFileSync(path.resolve(import.meta.dirname, '../../infra/keycloak/realm-mish.json'), 'utf8'),
) as { users: { username: string; credentials: { value: string }[] }[] };

export function passwordOf(username: TestUser): string {
  const user = realm.users.find((u) => u.username === username);
  const value = user?.credentials[0]?.value;
  if (!value) throw new Error(`${username} is not a user of the local test realm`);
  return value;
}

/** A Keycloak path of the realm's login flow (the form, or the form shown again after a failed attempt). */
export const KEYCLOAK_LOGIN = /\/auth\/realms\/mish\/(protocol\/openid-connect\/auth|login-actions\/)/;
/**
 * Keycloak's message under the user name field: wrong user name or password, or a temporary brute-force lock
 * (keycloak.v2 login theme of Keycloak 26; `#input-error` was the id of the older theme).
 */
const INPUT_ERROR = '#input-error-username, #input-error';

export class SignInRejected extends Error {}

/**
 * Fills the Keycloak form and reads Keycloak's answer to the POST: back in the app, or the form with an error.
 * A rejected password fails at once with Keycloak's message (old system #61: a login error, never a timeout). A form
 * that comes back without a field error is Keycloak discarding a stale authentication session ("login attempt timed
 * out", old system #60 after a restart): it is submitted once more, as the old suite measured that to be enough.
 */
export async function signIn(page: Page, username: string, password = passwordOf(username as TestUser)): Promise<void> {
  await putDataNoticeAway(page.context());
  for (let attempt = 1; ; attempt++) {
    await page.waitForURL(KEYCLOAK_LOGIN);
    await page.locator('#username').fill(username);
    await page.locator('#password').fill(password);
    // The form posts to Keycloak; its answer decides: a redirect leads on (to the app, or once more to Keycloak), a
    // page is the form again, with a field error (rejected) or without one (stale session discarded).
    const answer = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.request().isNavigationRequest() &&
        KEYCLOAK_LOGIN.test(new URL(r.url()).pathname),
    );
    // Marks the current document, so the form Keycloak answers with is told apart from the one just submitted.
    await page.evaluate(() => ((window as unknown as { submitted?: boolean }).submitted = true));
    await page.locator('#kc-login').click();
    const response = await answer;
    let outcome: 'app' | 'rejected' | 'again';
    if (response.status() >= 300 && response.status() < 400) {
      await page.waitForURL((url) => !KEYCLOAK_LOGIN.test(url.pathname), { timeout: 30_000 });
      outcome = 'app';
    } else {
      const fresh = () =>
        page.evaluate(() => !(window as unknown as { submitted?: boolean }).submitted).catch(() => false);
      await expect.poll(fresh, { message: 'Keycloak answered but the page did not change' }).toBe(true);
      await page.locator('#kc-login').waitFor();
      outcome = (await page.locator(INPUT_ERROR).isVisible()) ? 'rejected' : 'again';
    }
    if (outcome === 'app') return;
    if (outcome === 'rejected')
      throw new SignInRejected(
        `Keycloak rejected ${username}: ${(await page.locator(INPUT_ERROR).textContent())?.trim()}`,
      );
    if (attempt === 2) throw new Error(`Keycloak discarded the sign-in of ${username} twice; is it still starting?`);
    console.info(
      `[e2e][sign-in] Keycloak showed the form again for ${username} without an error; submitting once more`,
    );
  }
}

/** The Keycloak form shows its field error (wrong credentials) and the user is still on the form. */
export async function expectSignInError(page: Page): Promise<void> {
  await expect(page.locator(INPUT_ERROR)).toBeVisible();
  await expect(page.locator('#kc-login')).toBeVisible();
  expect(page.url()).toMatch(KEYCLOAK_LOGIN);
}
