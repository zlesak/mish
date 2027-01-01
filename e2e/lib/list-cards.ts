// The card of a listing with and without a picture (#856, CH-055, MOD-041), measured in the browser: the specs of the
// lists of chapters and of models share it.
import { expect, type Locator, type Page } from '@playwright/test';

export const CARD_WIDTHS = [320, 390, 1280] as const;
export const CARD_HEIGHT = 700;

/** The row of the list whose heading is `name`. */
export const card = (page: Page, name: string): Locator =>
  page.getByRole('listitem').filter({ has: page.getByRole('heading', { level: 2, name, exact: true }) });

const boxOf = async (locator: Locator) => (await locator.boundingBox())!;
const centre = (box: { y: number; height: number }) => box.y + box.height / 2;

/**
 * The picture is small at the left at every width. On a phone the badge is the first item of the line with the details;
 * on a wide screen it is at the end of the title's line.
 */
export async function expectCard(
  row: Locator,
  { width, badge, pictured }: { width: number; badge: string; pictured: boolean },
): Promise<void> {
  const image = row.locator('img');
  await expect(image).toHaveCount(pictured ? 1 : 0);
  // The picture is there, so the sizes below are those the reader sees.
  if (pictured) await expect(image).toHaveJSProperty('complete', true);
  const heading = row.getByRole('heading', { level: 2 });
  const [outer, title, state, detail] = await Promise.all(
    [row, heading, row.getByText(badge, { exact: true }), row.locator('dl > div').first()].map(boxOf),
  );
  const frame = pictured ? await boxOf(image.locator('xpath=..')) : undefined;
  if (frame) await expect(image).toHaveCSS('object-fit', 'contain');
  if (width < 768) {
    expect(state!.y, 'the badge is under the title').toBeGreaterThanOrEqual(title!.y + title!.height - 1);
    expect(Math.abs(state!.x - title!.x), 'the badge starts the line').toBeLessThan(16);
    if (detail!.x > state!.x + state!.width)
      expect(Math.abs(centre(state!) - centre(detail!)), 'the details follow the badge').toBeLessThan(8);
    else expect(detail!.y, 'the details wrap under the badge').toBeGreaterThan(state!.y);
    if (frame) {
      expect(frame.width).toBeLessThanOrEqual(90);
      expect(frame.x + frame.width, 'the text is beside the picture').toBeLessThanOrEqual(title!.x);
      expect(frame.x - outer!.x).toBeLessThanOrEqual(18);
    }
  } else {
    expect(state!.x, 'the badge is at the end of the title line').toBeGreaterThan(title!.x + title!.width);
    expect(state!.y).toBeLessThan(title!.y + title!.height);
    if (frame) {
      expect(frame.width).toBeLessThanOrEqual(130);
      expect(frame.x + frame.width).toBeLessThanOrEqual(title!.x);
    }
  }
  expect(await row.page().evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
}
