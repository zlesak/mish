// The information page is a part of its own, loaded on the first visit (App.tsx). A link to it shows the old page and
// then the new one like any step inside the application (NAV-017): no loading page unless the part takes long.
import { expect, test, type Page } from '@playwright/test';
import { settle } from '../lib/routes';
import { catalogText, texts } from '../lib/texts';

const TITLE = catalogText('shell:info.title');
const h1 = (page: Page) => page.getByRole('heading', { level: 1 });
const painted = (page: Page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

/** Once the page is there, holds back every script asked for from then on: the part of the information page. */
async function holdScripts(page: Page) {
  await settle(page);
  await page.waitForLoadState('networkidle');
  // Every title the document has from now on: a loading page shown for a moment is in it.
  await page.evaluate(() => {
    const seen = ((window as unknown as { titles: string[] }).titles = [] as string[]);
    new MutationObserver(() => seen.push(document.title)).observe(document.head, { subtree: true, childList: true });
  });
  let release!: (fail?: boolean) => void;
  const held = new Promise<boolean | undefined>((resolve) => (release = resolve));
  let asked!: () => void;
  const requested = new Promise<void>((resolve) => (asked = resolve));
  await page.route(/\/static\/js\/async\//, async (route) => {
    asked();
    if (await held) return route.abort();
    await route.continue();
  });
  return { requested, release };
}
const titles = (page: Page) => page.evaluate(() => (window as unknown as { titles: string[] }).titles);
const loadingSeen = async (page: Page) =>
  (await titles(page)).some((title) => title.includes(texts.shell.remote.loading));

const ways = [
  ['the link of the start page', (page: Page) => page.locator('main a[href="/info"]').click()],
  ['a link of the footer to a section', (page: Page) => page.locator('footer a[href="/info#contact"]').click()],
  ['the keyboard', (page: Page) => page.locator('footer a[href="/info#contact"]').press('Enter')],
] as const;

async function goesStraightThere(page: Page, follow: (page: Page) => Promise<void>) {
  await page.goto('/');
  const { requested, release } = await holdScripts(page);
  const before = await h1(page).textContent();
  await follow(page);
  await requested;
  await painted(page);
  await expect(h1(page)).toHaveText(before!);
  release();
  await expect(h1(page)).toHaveText(TITLE);
  expect(await loadingSeen(page)).toBe(false);
}

test.describe('the first visit to the information page from inside the application', () => {
  for (const [name, follow] of ways) {
    test(`by ${name} shows no loading page`, { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
      await goesStraightThere(page, follow);
    });
  }

  test.describe('by touch', () => {
    test.use({ hasTouch: true });
    test('shows no loading page', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
      await goesStraightThere(page, (p) => p.locator('footer a[href="/info#contact"]').tap());
    });
  });

  test('shows the loading page once the part takes long', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/');
    const { release } = await holdScripts(page);
    await page.locator('footer a[href="/info#contact"]').click();
    await expect(h1(page)).toHaveText(texts.shell.remote.loading);
    release();
    await expect(h1(page)).toHaveText(TITLE);
    await expect(page.locator('#contact')).toBeInViewport();
  });

  test('that does not arrive says so, with a retry', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/');
    const { release } = await holdScripts(page);
    release(true);
    await page.locator('footer a[href="/info#contact"]').click();
    await expect(h1(page)).toHaveText(texts.shell.remote.failedTitle);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.getByRole('button', { name: texts.shell.error.retry }).click();
    await expect(h1(page)).toHaveText(TITLE);
  });

  // The entry of the information page is left over from an earlier load of the document, so the part is not there yet.
  // React shows the loading page for a step of the history that has to wait, as it does for any part not yet loaded.
  test('by Forward and Back again after a reload', { tag: ['@shell', '@cross-browser'] }, async ({ page }) => {
    await page.goto('/');
    await settle(page);
    const start = await h1(page).textContent();
    await page.locator('main a[href="/info"]').click();
    await expect(h1(page)).toHaveText(TITLE);
    await page.goBack();
    await expect(h1(page)).toHaveText(start!);
    await page.reload();
    await settle(page);
    await page.goForward();
    await expect(h1(page)).toHaveText(TITLE);
    await page.goBack();
    await expect(h1(page)).toHaveText(start!);
  });
});
