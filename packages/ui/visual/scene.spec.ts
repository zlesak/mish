// On a screen with a scene the header stays at the top on both sides of 64rem (#659, #854), in a window at least 30rem
// high. A screenshot of a page that is not scrolled cannot see that, so it is measured in the built Storybook (story
// Page/Scene).
import { expect, test } from '@playwright/test';

for (const [width, height, top] of [
  [1024, 500, 0],
  [1023, 500, 0],
  [1023, 479, -200],
] as const) {
  test(`the header of a page with a scene, scrolled at ${width}x${height}`, async ({ page }) => {
    // Low enough for the story to scroll.
    await page.setViewportSize({ width, height });
    await page.goto('/iframe.html?id=patterns-page--scene&viewMode=story');
    const header = page.getByRole('banner');
    await header.waitFor();
    await page.evaluate(() => window.scrollTo(0, 200));
    await expect.poll(() => header.evaluate((element) => Math.round(element.getBoundingClientRect().top))).toBe(top);
  });
}
