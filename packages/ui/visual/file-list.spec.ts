// jsdom has no layout: where the buttons of a file row sit is checked on the built story (#973).
import { expect, test } from '@playwright/test';

/** Words of the rows' own text that are broken over two lines (file names may be), and where the buttons are. */
const rows = () =>
  [...document.querySelectorAll('#storybook-root li')].map((row) => {
    const [, name, , actions] = [...row.children];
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
    return { broken, below: actions!.getBoundingClientRect().top >= name!.getBoundingClientRect().bottom };
  });

for (const { width, fontSize, below } of [
  { width: 320, fontSize: '100%', below: true },
  { width: 390, fontSize: '100%', below: true },
  { width: 390, fontSize: '200%', below: true },
  { width: 1024, fontSize: '100%', below: false },
]) {
  test(`file rows at ${width} px, text ${fontSize}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.goto('/iframe.html?id=patterns-filelist--all-states&viewMode=story');
    await page.locator('body.sb-show-main').waitFor({ state: 'attached' });
    await page.addStyleTag({ content: `html { font-size: ${fontSize} }` });
    await page.evaluate(() => document.fonts.ready);
    for (const row of await page.evaluate(rows)) expect(row).toEqual({ broken: [], below });
  });
}
