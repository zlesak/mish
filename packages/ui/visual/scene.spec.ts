// #659: on a screen with a scene the header stays at the top from 64rem. A screenshot of a page that is not scrolled
// cannot see that, so it is measured in the built Storybook (story Page/Scene).
import { expect, test } from '@playwright/test';

for (const [width, top] of [
  [1024, 0],
  [1023, -200],
] as const) {
  test(`the header of a page with a scene, scrolled at ${width} px`, async ({ page }) => {
    // Low enough for the story to scroll, high enough (30rem) for the header to stay.
    await page.setViewportSize({ width, height: 500 });
    await page.goto('/iframe.html?id=patterns-page--scene&viewMode=story');
    const header = page.getByRole('banner');
    await header.waitFor();
    await page.evaluate(() => window.scrollTo(0, 200));
    await expect.poll(() => header.evaluate((element) => Math.round(element.getBoundingClientRect().top))).toBe(top);
  });
}
