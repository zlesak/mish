// #934: the messages of parts that did not load (a dialog's, the help's) stack and cover none of each other's buttons.
// Layout is beyond jsdom: the two stylesheets as they are, on the elements in the order in which the page has them.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const css = (file: string) => readFileSync(new URL(`../src/patterns/${file}`, import.meta.url), 'utf8');
const sheets = [css('LazySection/LazySection.module.css'), css('Toggletip/Toggletip.module.css')];
/** The tokens the offsets are made of, and a cookie bar. */
const tokens = ':root { --mish-space-2: 8px; --mish-space-4: 16px; --mish-cookie-bar-height: 50px; }';

for (const width of [1280, 320]) {
  for (const first of ['dialog', 'help']) {
    test(`messages stack at ${width} px, the ${first}'s came first`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await page.setContent('<!doctype html><div></div><div></div>');
      for (const content of [tokens, ...sheets]) await page.addStyleTag({ content });
      // As the page does it: the dialogs' messages at the start of the body, the help's in a later container.
      await page.evaluate((order) => {
        const add = (parent: Element, className: string, name: string) => {
          const message = document.createElement('div');
          message.className = className;
          message.innerHTML = `<button style="block-size: 44px">${name}</button>`;
          parent.append(message);
        };
        const [layer, container] = document.querySelectorAll('body > div');
        const help = () => add(container!, 'message', 'help');
        if (order === 'help') help();
        for (const name of ['one', 'two']) add(layer!, 'floating', name);
        if (order === 'dialog') help();
      }, first);

      const boxes = [];
      for (const name of ['one', 'two', 'help']) {
        const button = page.getByRole('button', { name });
        // Refused when something lies over it.
        await button.click({ trial: true, timeout: 2000 });
        boxes.push((await button.boundingBox())!);
      }
      // Upwards in the order of the document, the lowest above the cookie bar.
      expect(boxes[0]!.y + boxes[0]!.height).toBeLessThanOrEqual(800 - 50);
      expect(boxes[1]!.y + boxes[1]!.height).toBeLessThanOrEqual(boxes[0]!.y);
      expect(boxes[2]!.y + boxes[2]!.height).toBeLessThanOrEqual(boxes[1]!.y);
    });
  }
}
