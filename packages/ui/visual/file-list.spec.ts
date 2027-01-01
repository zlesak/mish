// jsdom has no layout: where the buttons of a file row sit is checked on the built story (#973).
import { expect, test, type Page } from '@playwright/test';

/**
 * Per row: words of its own text broken over two lines (file names may be), whether the buttons are under the name,
 * whether the badge of the type shows and whether the name has most of the row.
 */
const rows = () =>
  [...document.querySelectorAll('#storybook-root li')].map((row) => {
    const [type, name, , actions] = [...row.children];
    const broken: string[] = [];
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      const text = node.textContent ?? '';
      if (node.parentElement!.closest('button, [aria-hidden]') || /\.[a-z]{3}\b/.test(text)) continue;
      for (const word of text.matchAll(/\p{L}+/gu)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) broken.push(word[0]);
      }
    }
    const box = name!.getBoundingClientRect();
    return {
      broken,
      below: actions!.getBoundingClientRect().top >= box.bottom,
      badge: type!.getClientRects().length > 0,
      wide: box.width > row.getBoundingClientRect().width / 2,
    };
  });

async function measure(page: Page, story: string, width: number, fontSize = '100%') {
  await page.setViewportSize({ width, height: 720 });
  await page.goto(`/iframe.html?id=patterns-filelist--${story}&viewMode=story`);
  // The body is marked as shown before the rows are there.
  await expect(page.locator('#storybook-root li')).toHaveCount(6);
  await page.addStyleTag({ content: `html { font-size: ${fontSize} }` });
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(rows);
}

// The list is 32 px narrower than the viewport here: 511 and 513 px are either side of 30rem, 351 and 353 of 20rem.
for (const { width, fontSize = '100%', below, badge } of [
  { width: 320, below: true, badge: false },
  { width: 351, below: true, badge: false },
  { width: 353, below: true, badge: true },
  { width: 390, below: true, badge: true },
  { width: 390, fontSize: '200%', below: true, badge: false },
  { width: 511, below: true, badge: true },
  { width: 513, below: false, badge: true },
  { width: 1024, below: false, badge: true },
]) {
  test(`file rows at ${width} px, text ${fontSize}`, async ({ page }) => {
    for (const row of await measure(page, 'all-states', width, fontSize))
      expect(row).toMatchObject({ broken: [], below, badge });
  });
}

// A compact list stacks like any other when it is narrow.
for (const { width, badge } of [
  { width: 320, badge: false },
  { width: 390, badge: true },
]) {
  test(`compact file rows at ${width} px`, async ({ page }) => {
    for (const row of await measure(page, 'compact', width))
      expect(row).toEqual({ broken: [], below: true, badge, wide: true });
  });
}
