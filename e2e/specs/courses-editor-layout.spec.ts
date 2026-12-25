// #863: the course and its chapters in the editor – beside each other from a tablet up, below each other on a phone.
// A new course of alice's, not saved.
import { expect, test, type Locator } from '@playwright/test';
import { useSession } from '../lib/session';
import { catalogText } from '../lib/texts';

test.beforeEach(async ({ context }) => {
  await useSession(context, 'alice');
});

const box = async (locator: Locator) => (await locator.boundingBox())!;

for (const [width, height, beside] of [
  [1280, 800, true],
  [768, 1024, true],
  [390, 844, false],
] as const) {
  test(
    `the cards of a new course stand ${beside ? 'beside' : 'below'} each other at ${width} px`,
    { tag: ['@courses', '@stack'] },
    async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto('/courses/new');
      const course = page.getByRole('heading', { level: 2, name: catalogText('courses:editor.basics'), exact: true });
      const chapters = page.getByRole('heading', {
        level: 2,
        name: catalogText('courses:editor.chapters.title', { count: 0 }),
      });
      await expect(chapters).toBeVisible();
      const [first, second] = [await box(course), await box(chapters)];
      if (beside) {
        expect(Math.abs(second.y - first.y)).toBeLessThanOrEqual(1);
        expect(second.x).toBeGreaterThan(width / 2);
      } else {
        expect(second.y).toBeGreaterThan(first.y + first.height);
        expect(Math.abs(second.x - first.x)).toBeLessThanOrEqual(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );
    },
  );
}
