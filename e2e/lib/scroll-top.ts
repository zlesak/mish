// "Nahoru" never covers content (#288): on narrow screens it is a link in the footer, on wide ones a button in the
// free gutter right of the content column (hidden when there is none). Shared by the reader and model detail specs.
import { expect, type Locator, type Page } from '@playwright/test';
import { texts } from './texts';

const label = texts.shell.scrollTop;
// Exact: kept from #288, when a "Nahoru: pohled z +Y" arrow of the view cube also started with the word.
const named = { name: label, exact: true } as const;

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Scrolls down in steps of one window height (the floating button appears after two) and, at every stop, checks that
 * each visible "Nahoru" (button or footer link) intersects none of the `covered` elements (bounding boxes, in the
 * window). At the end the footer link (below 84.5rem) or no button at all (the gutter is narrow) must be there.
 */
export async function expectScrollTopClear(page: Page, covered: Locator[]): Promise<void> {
  const viewport = page.viewportSize()!;
  const candidates = [page.getByRole('button', named), page.getByRole('link', named)];
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  const stops = new Set<number>();
  for (let y = 0; y < height; y += viewport.height) stops.add(y);
  stops.add(height);
  for (const y of stops) {
    await page.evaluate((top) => window.scrollTo(0, top), y);
    for (const candidate of candidates) {
      if (!(await candidate.isVisible())) continue;
      const own = (await candidate.boundingBox())!;
      for (const target of covered) {
        if (!(await target.first().isVisible())) continue;
        const other = (await target.first().boundingBox())!;
        expect(intersects(own, other), `"${label}" at scroll ${y} px covers a protected element`).toBe(false);
      }
    }
  }
  // At the end of the page: narrow screens have the footer link; wide ones either the button in the gutter or nothing.
  const narrow = viewport.width < 84.5 * 16;
  if (narrow) {
    await expect(page.getByRole('link', named)).toBeVisible();
    await expect(page.getByRole('button', named)).toHaveCount(0);
  } else {
    await expect(page.getByRole('link', named)).toBeHidden();
  }
}
