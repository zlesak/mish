// What a page prints in the dark mode (#770): the tokens of the light mode, and every surface with a colour of its own
// keeps it, so the text is readable on paper also without "background graphics". The public pages of the release.
import { expect, test, type Page } from '@playwright/test';

/** Every visible text of the page with its colours as printed, and the texts that stand out too little. */
const printed = (page: Page) =>
  page.evaluate(() => {
    const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const rgba = (color: string) => {
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = color;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data].map((value, i) => (i === 3 ? value / 255 : value));
    };
    const over = (top: number[], bottom: number[]) =>
      [0, 1, 2].map((i) => top[i]! * top[3]! + bottom[i]! * (1 - top[3]!)).concat(1);
    const luminance = (color: number[]) =>
      [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
        const value = color[i]! / 255;
        return sum + weight * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
      }, 0);
    /** What the paper carries under an element: a background is printed only where the page asks for it. */
    const under = (element: Element): number[] => {
      const parent = element.parentElement ? under(element.parentElement) : [255, 255, 255, 1];
      const style = getComputedStyle(element);
      return style.printColorAdjust === 'exact' ? over(rgba(style.backgroundColor), parent) : parent;
    };
    const texts: string[] = [];
    const pale: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>('body *')) {
      const text = [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent!.trim())
        .join(' ')
        .trim();
      const box = element.getBoundingClientRect();
      if (!text || box.width <= 2 || box.height <= 2 || !element.checkVisibility({ visibilityProperty: true }))
        continue;
      if (element.closest(':disabled, [aria-disabled="true"]')) continue;
      const style = getComputedStyle(element);
      const behind = under(element);
      const [light, dark] = [luminance(over(rgba(style.color), behind)), luminance(behind)].sort((a, b) => b - a);
      const ratio = (light! + 0.05) / (dark! + 0.05);
      const size = parseFloat(style.fontSize);
      const needed = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
      texts.push(`${text.slice(0, 30)} ${style.color} on ${behind.map(Math.round).join()}`);
      if (ratio < needed) pale.push(`${text.slice(0, 30)} ${ratio.toFixed(1)}:1`);
    }
    const pictures = [...document.querySelectorAll<HTMLImageElement>('img')]
      .filter((img) => img.checkVisibility())
      .map((img) => img.getAttribute('src'));
    return { texts, pale, pictures };
  });

const modes = [
  { name: 'by the system', colorScheme: 'dark' as const, setting: null },
  { name: 'by the setting', colorScheme: 'light' as const, setting: 'dark' },
];

for (const { name, colorScheme, setting } of modes) {
  test(`print in the dark mode ${name}: the colours of the light mode, readable`, async ({ page }) => {
    const manifest = (await (await page.request.get('/docs/index.json')).json()) as { id: string; roles: string[] }[];
    const guide = manifest.find((entry) => entry.roles.length === 0) ?? manifest[0]!;
    for (const path of ['/', '/info', `/help/${guide.id}`]) {
      const paper = async (dark: boolean) => {
        await page.emulateMedia({ media: 'screen', colorScheme: dark ? colorScheme : 'light' });
        await page.goto(path);
        await expect(page.locator('[data-prerendered]')).toHaveCount(0);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await page.waitForLoadState('networkidle');
        if (dark && setting)
          await page.evaluate((mode) => document.documentElement.setAttribute('data-theme', mode), setting);
        await page.emulateMedia({ media: 'print' });
        // A colour that eases from the screen's to the paper's would be read on the way.
        await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => null))));
        return printed(page);
      };
      const light = await paper(false);
      const dark = await paper(true);
      expect(dark.pale, path).toEqual([]);
      expect(light.pale, path).toEqual([]);
      expect(dark.texts, path).toEqual(light.texts);
      expect(dark.pictures, path).toEqual(light.pictures);
    }
  });
}
