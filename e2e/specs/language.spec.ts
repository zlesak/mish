// NAV-020: somebody who is not signed in chooses the language in the header, on a phone in the menu.
import { expect, test, type Page } from '@playwright/test';
import en from '../../packages/i18n/locales/en/shell.json' with { type: 'json' };
import { texts } from '../lib/release';

const stack = !!process.env['BASE_URL'];
const SIGN_IN = /\/auth\/realms\/mish\/protocol\/openid-connect\/auth\?/;

/** The local release server has no Keycloak: enough of it for the page to leave for the sign-in. */
async function standInKeycloak(page: Page) {
  await page.route('**/auth/realms/mish/.well-known/openid-configuration', (route) => {
    const issuer = `${new URL(route.request().url()).origin}/auth/realms/mish`;
    return route.fulfill({
      json: {
        issuer,
        authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
        token_endpoint: `${issuer}/protocol/openid-connect/token`,
      },
    });
  });
  await page.route(SIGN_IN, (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Sign-in form</h1>' }));
}

test(
  'a visitor switches to English and back: at once, over a reload and on the sign-in page',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page }) => {
    await page.goto('/info');
    // The page itself, with its header: not the loading page before it.
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(texts.info.title);
    const banner = page.getByRole('banner');
    const toEnglish = banner.getByRole('button', { name: 'English' });
    await expect(toEnglish).toHaveAttribute('lang', 'en');
    await toEnglish.press('Enter');
    const toCzech = banner.getByRole('button', { name: 'Čeština' });
    await expect(toCzech).toBeFocused();
    await expect(toCzech).toHaveAttribute('lang', 'cs');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(banner.getByRole('link', { name: en.account.signIn })).toBeVisible();

    await page.reload();
    await expect(toCzech).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    if (!stack) await standInKeycloak(page);
    const asked = page.waitForRequest((request) => SIGN_IN.test(request.url()) && request.isNavigationRequest());
    await banner.getByRole('link', { name: en.account.signIn }).click();
    const request = await asked;
    expect(new URL(request.url()).searchParams.get('ui_locales')).toBe('en');
    await page.waitForURL(SIGN_IN);
    if (stack) await expect(page.locator('html')).toHaveAttribute('lang', 'en');

    await page.goBack();
    await toCzech.click();
    await expect(banner.getByRole('link', { name: texts.shell.account.signIn })).toBeVisible();
    await page.reload();
    await expect(toEnglish).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'cs');
  },
);

test(
  'on a phone the switch is in the menu; with English the Czech landing page is never shown',
  { tag: ['@shell', '@cross-browser'] },
  async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto('/');
    const banner = page.getByRole('banner');
    await expect(banner.getByRole('button', { name: 'English' })).toHaveCount(0);
    await banner.getByRole('button', { name: texts.shell.nav.menu }).click();
    const sheet = page.getByRole('dialog');
    await sheet.getByRole('button', { name: 'English' }).press('Enter');
    await expect(sheet.getByRole('button', { name: 'Čeština' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(banner.getByRole('button', { name: en.nav.menu })).toBeFocused();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    // Without the app's scripts only what is pre-rendered could show.
    await page.route('**/static/js/**/*.js', (route) => route.abort());
    await page.reload();
    await expect(page.locator('[data-prerendered]')).not.toBeVisible();
    await expect(page.getByRole('alert')).toContainText('The page could not be loaded.');
  },
);
