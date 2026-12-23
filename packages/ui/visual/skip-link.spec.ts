// #710: focusing the skip link must not move a scrolled page, and the link must not be printed. Layout and print media
// are beyond jsdom and a screenshot, so it is measured in the built Storybook (story AppHeader/MobileMenu).
import { expect, test } from '@playwright/test';

for (const width of [390, 1280]) {
  test(`the skip link of a scrolled page at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto('/iframe.html?id=patterns-appheader--mobile-menu&viewMode=story');
    const header = page.locator('header');
    await header.waitFor();
    // The story is the header alone: a page's content long enough to scroll, beside the header as on a page (a sticky
    // header stays only within its parent).
    await page.evaluate(() => {
      const main = document.createElement('main');
      main.id = 'main-content';
      main.tabIndex = -1;
      main.style.blockSize = '3000px';
      document.querySelector('header')!.parentElement!.append(main);
    });
    await page.evaluate(() => window.scrollTo(0, 1000));
    // On the phone the header has left (it marks that after the scroll event); on a wide window it has scrolled away
    // with the page.
    if (width === 390) await expect(header).toHaveAttribute('data-away', '');
    await expect
      .poll(() => header.evaluate((element) => element.getBoundingClientRect().bottom))
      .toBeLessThanOrEqual(0);

    await page.keyboard.press('Tab');
    const link = page.getByRole('link', { name: 'Přeskočit na obsah' });
    await expect(link).toBeFocused();
    // Read once, not polled: the link has to be in its place as the focus arrives.
    const seen = await link.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const inside = box.top >= 0 && box.left >= 0 && box.bottom <= innerHeight && box.right <= innerWidth;
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { scrolled: window.scrollY, inside, onTop: hit === element };
    });
    expect(seen).toEqual({ scrolled: 1000, inside: true, onTop: true });

    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();

    await page.emulateMedia({ media: 'print' });
    // By its target: what is not displayed has no role to be found by.
    await expect(header.locator('a[href="#main-content"]')).toHaveCSS('display', 'none');
  });
}
