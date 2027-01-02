// The pages of a phone (390 x 844): the overview's rows lead on as a whole and a block has at most three of them, and
// the footer keeps every link.
import { expect, test } from '@playwright/test';
import { useSession } from '../lib/session';
import { texts } from '../lib/texts';

test.use({ viewport: { width: 390, height: 844 } });

test(
  'the overview on a phone: whole rows lead on, three rows in a block, one link in each',
  { tag: ['@stack'] },
  async ({ page, context }) => {
    await useSession(context, 'bart');
    await page.goto('/dashboard');
    const news = page.getByRole('region', { name: texts.dashboard.news.title });
    const rows = news.getByRole('listitem');
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeLessThanOrEqual(3);
    await expect(news.getByRole('link', { name: texts.dashboard.drafts.allChapters })).toBeVisible();
    const row = rows.first();
    await expect(row.getByRole('link')).toHaveCount(1);
    const href = await row.getByRole('link').getAttribute('href');
    // Far from the arrow: the start of the row.
    await row.click({ position: { x: 4, y: 4 } });
    await expect(page).toHaveURL(new RegExp(`${href!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  },
);

test('the footer on a phone is short and keeps every link', async ({ page }) => {
  await page.goto('/info');
  const footer = page.getByRole('contentinfo');
  await expect(footer.getByRole('link')).not.toHaveCount(0);
  // Read again while the page is redrawn: a footer being replaced has no box.
  await expect.poll(async () => (await footer.boundingBox())?.height ?? Infinity).toBeLessThanOrEqual(200);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('the title "Dokumentace" stays on one line at double text size (#1056)', async ({ page }) => {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/help');
    await page.evaluate(() => (document.documentElement.style.fontSize = '200%'));
    const title = page.getByRole('heading', { level: 1, name: texts.docs.title });
    await expect(title).toBeVisible();
    expect(
      await title.evaluate((h) => h.getBoundingClientRect().height / parseFloat(getComputedStyle(h).lineHeight)),
    ).toBeLessThan(1.5);
  }
});
