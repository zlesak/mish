// #841: the browser forbids the site to keep data: the getters of `window` themselves throw. The pages open and the
// sign-in says why it cannot be used. Runs against the local release too: the API is made up, Keycloak is never asked.
import { expect, test, type Page } from '@playwright/test';
import { settle } from '../lib/routes';
import { catalogText, texts } from '../lib/texts';

const h1 = (page: Page) => page.getByRole('heading', { level: 1 });

/** Forbids the stores; returns the page errors and the requests to the sign-in service seen from now on. */
async function forbid(page: Page, stores: readonly string[]) {
  const seen = { errors: [] as string[], keycloak: [] as string[] };
  page.on('pageerror', (error) => seen.errors.push(String(error)));
  await page.route('**/api/**', (route) => route.fulfill({ status: 404, json: {} }));
  await page.route('**/auth/realms/**', (route) => {
    seen.keycloak.push(route.request().url());
    return route.abort();
  });
  await page.addInitScript((names) => {
    for (const name of names)
      Object.defineProperty(window, name, {
        configurable: true,
        get() {
          throw new DOMException('The operation is insecure.', 'SecurityError');
        },
      });
  }, stores);
  return seen;
}

/** The page of a sign-in that cannot work, and nothing that would lead away from it. */
async function saysWhyNot(page: Page) {
  await expect(page.getByRole('alert')).toHaveText(catalogText('shell:signIn.blockedText'));
  await expect(page.getByText(catalogText('shell:signIn.blockedHint'))).toBeVisible();
  await expect(page.getByRole('button', { name: catalogText('shell:signIn.retry') })).toBeVisible();
}

const cases = [
  ['the storages', ['localStorage', 'sessionStorage']],
  ['the storages and IndexedDB', ['localStorage', 'sessionStorage', 'indexedDB']],
] as const;

for (const [name, stores] of cases) {
  test.describe(`#841: ${name} forbidden`, { tag: ['@shell', '@cross-browser'] }, () => {
    test('the landing page, the information page and the help open', async ({ page }) => {
      const seen = await forbid(page, stores);
      for (const path of ['/', '/info', '/help']) {
        await page.goto(path);
        await settle(page);
        await expect(h1(page)).toBeVisible();
        await expect(h1(page)).not.toHaveText(texts.shell.error.title);
      }
      await page.locator('main a[href^="/help/"]').first().click();
      await settle(page);
      await expect(h1(page)).toBeVisible();
      expect(seen).toEqual({ errors: [], keycloak: [] });
    });

    test('"Přihlásit se" and a protected page say why the sign-in cannot work', async ({ page }) => {
      const seen = await forbid(page, stores);
      await page.goto('/models');
      await settle(page);
      await page
        .getByRole('main')
        .getByRole('button', { name: catalogText('models:signIn.button') })
        .click();
      await expect(page).toHaveURL(/\/sign-in\?return=%2Fmodels$/);
      await saysWhyNot(page);
      for (const path of ['/sign-in', '/dashboard']) {
        await page.goto(path);
        await saysWhyNot(page);
        await expect(page).toHaveURL(new RegExp(`${path}$`));
      }
      expect(seen).toEqual({ errors: [], keycloak: [] });
    });
  });
}
