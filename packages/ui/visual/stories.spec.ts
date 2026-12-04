// Every story of the built Storybook (dist/storybook/index.json), light and dark. Stories tagged `viewport-320` are
// rendered 320 CSS px wide (WCAG 1.4.10). Missing baseline: run with --update-snapshots in the Playwright image.
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

interface IndexEntry {
  id: string;
  type: 'story' | 'docs';
  tags?: string[];
}

const index = JSON.parse(readFileSync(new URL('../dist/storybook/index.json', import.meta.url), 'utf8')) as {
  entries: Record<string, IndexEntry>;
};
/**
 * Stories whose render differs by a pixel or two between runs of the same image (anti-aliasing of a wrapped line);
 * a few pixels of tolerance, only for them: every other story must match exactly.
 */
const FLAPPING: Record<string, number> = { 'patterns-filterbar--mobile-320-closed': 8 };
const stories = Object.values(index.entries).filter((e) => e.type === 'story' && !e.tags?.includes('skip-visual'));

for (const story of stories) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${story.id} ${colorScheme}`, async ({ page }) => {
      if (story.tags?.includes('viewport-320')) await page.setViewportSize({ width: 320, height: 720 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.goto(`/iframe.html?id=${story.id}&viewMode=story`);
      // Storybook marks the body once the story rendered. Not a child of #storybook-root: dialogs and toasts render
      // in a portal, and React Aria collections start with a hidden template. Then fonts and two frames (popovers
      // position themselves after layout).
      await page.locator('body.sb-show-main').waitFor({ state: 'attached' });
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await expect(page).toHaveScreenshot(`${story.id}--${colorScheme}.png`, {
        fullPage: true,
        maxDiffPixels: FLAPPING[story.id] ?? 0,
      });
    });
  }
}
