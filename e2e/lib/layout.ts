import { expect, type Locator, type Page } from '@playwright/test';

export const box = async (locator: Locator) => (await locator.boundingBox())!;

/** Where the furthest of `parts` ends on the right. */
async function rightEdge(parts: Locator): Promise<number> {
  await expect(parts.first()).toBeVisible();
  const boxes = await Promise.all((await parts.all()).map(box));
  return Math.max(...boxes.map(({ x, width }) => x + width));
}

/** The cards of `path` end where those of the overview do: the page takes the full width of the content (#863). */
export async function expectAsWideAsOverview(page: Page, path: string, parts: string): Promise<void> {
  await page.goto('/dashboard');
  const overview = await rightEdge(page.locator('main section'));
  await page.goto(path);
  await expect.poll(async () => Math.abs((await rightEdge(page.locator(parts))) - overview)).toBeLessThanOrEqual(1);
}
