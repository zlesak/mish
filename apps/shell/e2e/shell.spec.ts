// The shell and its two remotes on the assembled release: MF-06 resilience, #39 page rules and axe, the lazy account
// menu, toasts from a remote in the shell's region (W6 fixture e2e ported to the real apps), fonts under the CSP.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { reactAriaStyleHashes } from '../../../tools/guards/src/react-aria-styles';
import { apps, recordJs, texts, uiEntriesIn } from './release';

/** Collects CSP violations and page errors from the first byte. */
function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy|Refused to/i.test(message.text())) {
      errors.push(message.text());
    }
  });
  page.on('pageerror', (error) => errors.push(error.message));
  return errors;
}

const h1 = (page: Page) => page.getByRole('heading', { level: 1 });

test('every route has one h1, a unique title and no serious or critical axe violation', async ({ page }) => {
  const errors = watchErrors(page);
  const titles = new Set<string>();
  for (const [path, title] of [
    ['/', texts.shell.home.title],
    ['/models', texts.models.page.title],
    ['/chapters', texts.chapters.page.title],
  ] as const) {
    await page.goto(path);
    await expect(h1(page)).toHaveText(title);
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page).toHaveTitle(`${title} – ${texts.shell.app.name}`);
    titles.add(await page.title());
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
      .analyze();
    const severe = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(severe.map((v) => `${path}: ${v.id} (${v.impact})`)).toEqual([]);
  }
  expect(titles.size).toBe(3);
  expect(errors).toEqual([]);
});

test('header navigation switches remotes without reloading the shell; focus moves to the new main', async ({
  page,
}) => {
  await page.goto('/');
  const marker = await page.evaluate(() => ((window as unknown as { shellLoad: number }).shellLoad = Math.random()));
  const nav = page.getByRole('navigation', { name: texts.shell.nav.label });
  await nav.getByRole('link', { name: texts.shell.nav.models }).click();
  await expect(h1(page)).toHaveText(texts.models.page.title);
  await expect(nav.getByRole('link', { name: texts.shell.nav.models })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#main-content')).toBeFocused();
  await nav.getByRole('link', { name: texts.shell.nav.chapters }).click();
  await expect(h1(page)).toHaveText(texts.chapters.page.title);
  expect(await page.evaluate(() => (window as unknown as { shellLoad: number }).shellLoad)).toBe(marker);
  await page.goBack();
  await expect(h1(page)).toHaveText(texts.models.page.title);
});

test('MF-06: an unreachable remoteEntry shows the catalog message, the other remote keeps working', async ({
  page,
}) => {
  await page.route('**/remotes/chapters/remoteEntry.js', (route) => route.abort());
  await page.goto('/chapters');
  await expect(page.getByRole('alert')).toHaveText(texts.shell.remote.failed, { timeout: 30_000 });
  await expect(h1(page)).toHaveText(texts.shell.remote.failedTitle);
  await page
    .getByRole('navigation', { name: texts.shell.nav.label })
    .getByRole('link', { name: texts.shell.nav.models })
    .click();
  await expect(h1(page)).toHaveText(texts.models.page.title);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the account menu loads @mish/ui/menu on first open and works with the keyboard', async ({ page }) => {
  const requested = recordJs(page);
  await page.goto('/');
  const trigger = page.getByRole('button', { name: texts.shell.account.menu });
  await expect(trigger).toHaveAttribute('aria-haspopup', 'menu');
  await page.waitForLoadState('networkidle');
  expect(uiEntriesIn(requested).has('menu')).toBe(false);

  await trigger.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: texts.shell.account.signIn })).toBeVisible();
  expect(uiEntriesIn(requested).has('menu')).toBe(true);
  await expect(menu.getByRole('menuitem', { name: texts.shell.account.signIn })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('button', { name: texts.shell.account.menu })).toBeFocused();

  await page.getByRole('button', { name: texts.shell.account.menu }).press('Enter');
  await page.getByRole('menuitem', { name: texts.shell.account.signIn }).press('Enter');
  // Sign-in returns to the page it started from: on the stack it goes on to Keycloak's login form (e2e/auth.spec.ts
  // signs in); on the local release server there is no Keycloak and the page says the service is unavailable.
  if (process.env['BASE_URL']) {
    await page.waitForURL(/\/auth\/realms\/mish\/protocol\/openid-connect\/auth\?/);
    return;
  }
  await expect(page).toHaveURL('/prihlaseni?navrat=%2F');
  await expect(h1(page)).toHaveText(texts.shell.signIn.title);
  await expect(page.getByRole('alert')).toHaveText(texts.errors.SERVICE_UNAVAILABLE);
});

test('a toast from a remote appears in the shell region; remotes carry no @mish/ui code', async ({ page }) => {
  const requested = recordJs(page);
  await page.goto('/models');
  await page.getByRole('button', { name: texts.models.page.refresh }).click();
  await expect(page.getByRole('region', { name: texts.shell.toast.region })).toContainText(texts.models.page.refreshed);
  // The models route downloads Button + toast (+ page template, header, footer), never the menu or a dialog.
  const entries = uiEntriesIn(requested);
  expect(entries.has('button') && entries.has('toast')).toBe(true);
  for (const absent of ['menu', 'dialog', 'select', 'tabs', 'text-field'])
    expect(entries.has(absent), absent).toBe(false);
  // Remote builds: no @mish/ui and no React Aria code anywhere (consume only, MF-01).
  for (const app of apps.filter((a) => a.role === 'remote')) {
    const withUi = Object.entries(app.chunkMap).filter(([, info]) =>
      info.packages.some((p) => p === '@mish/ui' || p.startsWith('react-aria') || p.startsWith('@react-aria/')),
    );
    expect(withUi, app.name).toEqual([]);
  }
});

test('web fonts are self-hosted and load under the production CSP', async ({ page }) => {
  const errors = watchErrors(page);
  const fonts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'font') fonts.push(request.url());
  });
  await page.goto('/');
  await expect(h1(page)).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  // The faces the home page renders (h1 in the display face, body text in the sans face) are loaded from the release.
  const loaded = await page.evaluate(() =>
    [...document.fonts].filter((face) => face.status === 'loaded').map((face) => face.family.replaceAll('"', '')),
  );
  expect(new Set(loaded)).toEqual(new Set(['Plus Jakarta Sans', 'Source Sans 3']));
  expect(fonts.length).toBeGreaterThan(0);
  for (const url of fonts) expect(new URL(url).origin).toBe(new URL(page.url()).origin);
  expect(errors).toEqual([]);
});

test('preloads the active remote: remoteEntry of /models is requested before the shell renders', async ({ page }) => {
  const order: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.endsWith('remoteEntry.js') || pathname.includes('/locales') || pathname.endsWith('.json'))
      order.push(pathname);
  });
  await page.goto('/models');
  await expect(h1(page)).toHaveText(texts.models.page.title);
  expect(order[0]).toBe('/remotes/models/remoteEntry.js');
  expect(order).not.toContain('/remotes/chapters/remoteEntry.js');
});

test('the styles React Aria injects are allowed by the CSP hashes (usePress here, usePreventScroll on iOS)', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await expect(h1(page)).toBeVisible();
  // usePress already injected its style on this page; usePreventScroll only does on iOS, so inject both texts the way
  // React Aria does and check the browser applied them (a blocked <style> has no sheet).
  const applied = await page.evaluate(
    (texts) => {
      return texts.map((text) => {
        const style = document.createElement('style');
        style.textContent = text;
        document.head.prepend(style);
        return style.sheet !== null && style.sheet.cssRules.length > 0;
      });
    },
    reactAriaStyleHashes().map((s) => s.text),
  );
  expect(applied).toEqual([true, true]);
  expect(errors).toEqual([]);
});
