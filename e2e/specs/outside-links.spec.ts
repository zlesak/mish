// NAV-031: a link out of MISH asks first; shown on the faculty logos of the public home page, the links out that need
// no sign-in and no data.
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { texts } from '../lib/release';

const shell = texts.shell;
const ADDRESS = 'https://www.lfhk.cuni.cz/';
const question = (page: Page) => page.getByRole('dialog', { name: shell.outsideLink.title });
const logo = (page: Page) => page.locator(`a[href="${ADDRESS}"]`);

test.beforeEach(async ({ context, page }) => {
  // Nothing leaves the stack: the other site is answered here.
  await context.route(`${ADDRESS}**`, (route) => route.fulfill({ contentType: 'text/html', body: 'outside' }));
  await page.goto('/');
  await logo(page).scrollIntoViewIfNeeded();
});

test('the question shows the address; staying returns to the link', async ({ page, context }) => {
  await logo(page).focus();
  await page.keyboard.press('Enter');
  await expect(question(page).getByText(ADDRESS)).toBeVisible();
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(question(page)).toHaveCount(0);
  await expect(logo(page)).toBeFocused();
  expect(context.pages()).toHaveLength(1);
});

test('the middle button asks; the confirmation opens a new window without an opener', async ({ page, context }) => {
  await logo(page).click({ button: 'middle' });
  await expect(question(page)).toBeVisible();
  expect(context.pages()).toHaveLength(1);
  // A press this soon after the question appears counts as the second of a double click.
  await page.waitForTimeout(600);
  const opened = context.waitForEvent('page');
  await question(page).getByRole('button', { name: shell.outsideLink.open }).click();
  const other = await opened;
  await other.waitForURL(ADDRESS);
  expect(await other.evaluate(() => [window.opener, document.referrer])).toEqual([null, '']);
  expect(new URL(page.url()).pathname).toBe('/');
});
